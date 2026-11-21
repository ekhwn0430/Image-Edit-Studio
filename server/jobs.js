import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readJson, writeJson, fail } from './storage.js';
import { MAX_DIMENSION, SIZE_MODES } from '../public/size-options.js';
import { prepareRegion, compositeRegion } from './region-edit.js';
import { jobProfile } from '../public/model-profiles.js';

export const ACTIVE = new Set(['loading', 'running', 'saving']);

export function originalName(value) {
  // Multipart filenames may arrive as Latin-1 bytes even when the browser sent UTF-8.
  if (![...value].some(char => char.codePointAt(0) > 255)) {
    try { value = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'latin1')); } catch { /* Keep an actual Latin-1 filename. */ }
  }
  return path.basename(value).slice(0, 200);
}

export function imageExtension(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png';
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return '.jpg';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  if (buffer.toString('ascii', 0, 2) === 'BM') return '.bmp';
  throw fail(400, 'PNG, JPEG, WebP, BMP 이미지 파일을 사용하세요.');
}

export function generationOptions(body) {
  const prompt = String(body.prompt || '').trim();
  if (!prompt || prompt.length > 8000) throw fail(400, '편집 지시문은 1~8,000자로 입력하세요.');
  const number = (key, fallback, min, max) => {
    const value = body[key] === undefined || body[key] === '' ? fallback : Number(body[key]);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw fail(400, `${key} 값이 범위를 벗어났습니다 (${min}~${max}).`);
    return value;
  };
  const sizeMode = body.sizeMode || 'manual';
  if (!SIZE_MODES.includes(sizeMode)) throw fail(400, '생성 크기 모드가 올바르지 않습니다.');
  const options = { prompt, sizeMode, preserveOriginal: body.preserveOriginal === true || body.preserveOriginal === 'true', width: number('width', 512, 64, MAX_DIMENSION), height: number('height', 512, 64, MAX_DIMENSION), steps: number('steps', 20, 1, 1000), seed: number('seed', 42, -1, 2147483647) };
  if (options.width % 16 || options.height % 16) throw fail(400, '너비와 높이는 16의 배수로 지정하세요.');
  // Optional override for experiments; null keeps the model profile's CFG.
  options.cfg = body.cfg === undefined || body.cfg === '' ? null : Number(body.cfg);
  if (options.cfg !== null && !(options.cfg >= 1 && options.cfg <= 20)) throw fail(400, 'cfg 값이 범위를 벗어났습니다 (1~20).');
  return options;
}

export function editPrompt(job) {
  return job.preserveOriginal
    ? `${job.prompt}\nImage 1 is the base photograph to edit. Other images: OBJECT DESIGN REFERENCES ONLY. Do not copy their room layout, windows, ceiling or camera angle.`
    : job.prompt;
}

export function buildArguments(job, directory) {
  const profile = jobProfile(job);
  return [
    '--backend', job.backend, '--diffusion-model', job.models.model.path,
    '--vae', job.models.vae.path, '--llm', job.models.text_encoder.path,
    ...(job.models.vision_encoder ? ['--llm_vision', job.models.vision_encoder.path] : []),
    ...(profile.modelArgs ? ['--model-args', profile.modelArgs] : []),
    '--cfg-scale', String(job.cfg ?? (job.preserveOriginal ? profile.regionCfg : profile.cfg)), '--sampling-method', 'euler',
    ...(profile.flowShift ? ['--flow-shift', String(profile.flowShift)] : []),
    ...(profile.sigmas ? ['--sigmas', 'qwen-image-2.1-turbo'] : []),
    '--offload-to-cpu', '--vae-tiling', '--steps', String(job.steps), '--width', String(job.generationWidth || job.width), '--height', String(job.generationHeight || job.height), '--seed', String(job.seed),
    ...[{ file: job.generationInput || job.input.file }, ...job.references].flatMap(image => ['-r', path.join(directory, image.file)]),
    '-p', editPrompt(job), '-o', path.join(directory, job.preserveOriginal ? 'generated.png' : 'output.png')
  ];
}

export function parseProgress(line, steps) {
  const match = line.match(/(?:^|\s)(\d+)\s*\/\s*(\d+)\s*-\s*[\d.]+\s*(?:it\/s|s\/it)/);
  if (!match || Number(match[2]) !== steps) return null;
  return { step: Number(match[1]), total: Number(match[2]), progress: Math.min(99, Math.round(100 * Number(match[1]) / Number(match[2]))) };
}

export class JobManager {
  constructor(root, library, publish, spawnEngine = spawn, runtime = null) {
    this.root = path.join(root, 'data', 'jobs');
    this.historyPath = path.join(root, 'data', 'history.json');
    fs.mkdirSync(this.root, { recursive: true });
    this.library = library;
    this.publish = publish;
    this.spawnEngine = spawnEngine;
    this.runtime = runtime;
    this.history = readJson(this.historyPath, []);
    for (const job of this.history) {
      if (ACTIVE.has(job.status)) { job.status = 'interrupted'; job.finishedAt = new Date().toISOString(); job.error = '서버가 종료되어 작업이 중단되었습니다.'; }
    }
    this.save();
  }

  get busy() { return !!this.active || this.starting || this.runtime?.changing || this.runtime?.state.phase === 'stopping'; }
  save() { writeJson(this.historyPath, this.history); }
  directory(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail(404, '실행 기록을 찾을 수 없습니다.');
    return path.join(this.root, id);
  }
  get(id) { const job = this.history.find(item => item.id === id); if (!job) throw fail(404, '실행 기록을 찾을 수 없습니다.'); return job; }
  view(job) {
    const asset = image => ({ ...image, url: `/media/${job.id}/${image.file}` });
    return { ...job, input: asset(job.input), references: job.references.map(asset), mask: job.mask ? asset(job.mask) : null, outputUrl: job.status === 'completed' ? `/media/${job.id}/output.png` : null };
  }
  list() { return this.history.map(job => this.view(job)); }
  changed(job, force = false) {
    if (!force && Date.now() - (this.lastPublish || 0) < 200) return;
    this.lastPublish = Date.now();
    this.publish('job', this.view(job));
  }

  async create(body, files) {
    if (this.busy) throw fail(409, '이미 실행 중인 작업이 있습니다. 완료하거나 중단한 뒤 실행하세요.');
    this.starting = true;
    let directory;
    try {
      const options = generationOptions(body);
      const selection = await this.library.resolve(Object.fromEntries(['model', 'vae', 'text_encoder', 'vision_encoder'].map(role => [role, body[role]])));
      if (selection.profile.fixedSteps || body.steps === undefined || body.steps === '') options.steps = selection.profile.steps;
      if (!options.preserveOriginal && (options.width % selection.profile.multiple || options.height % selection.profile.multiple)) throw fail(400, `이 모델의 너비와 높이는 ${selection.profile.multiple}px 단위로 지정하세요.`);
      if (this.runtime?.mode === 'standby') this.runtime.assertSelection(selection);
      const source = body.sourceJobId ? this.get(body.sourceJobId) : null;
      const upload = files.mainImage?.[0];
      const sourceImage = body.sourceImage || 'input';
      if (!['input', 'output'].includes(sourceImage)) throw fail(400, '재사용할 이미지 종류가 올바르지 않습니다.');
      if (sourceImage === 'output' && (upload || source?.status !== 'completed')) throw fail(400, '완료된 실행의 결과 이미지를 선택하세요.');
      if (!upload && !source) throw fail(400, '수정할 메인 이미지를 선택하세요.');
      let retained = [];
      try { retained = JSON.parse(body.retainedReferences || '[]'); } catch { throw fail(400, '참고 이미지 목록이 올바르지 않습니다.'); }
      if (!Array.isArray(retained) || retained.some(file => !source?.references.some(image => image.file === file))) throw fail(400, '이전 실행의 참고 이미지가 아닙니다.');
      if (retained.length + (files.referenceImages?.length || 0) > 2) throw fail(400, '참고 이미지는 최대 2장입니다.');
      const id = randomUUID();
      directory = this.directory(id);
      await fsp.mkdir(directory);
      const put = async (file, original, base) => {
        const handle = await fsp.open(file, 'r');
        const header = Buffer.alloc(12);
        try { await handle.read(header, 0, 12, 0); } finally { await handle.close(); }
        const name = `${base}${imageExtension(header)}`;
        await fsp.copyFile(file, path.join(directory, name));
        return { file: name, originalName: originalName(original) };
      };
      const input = upload ? await put(upload.path, upload.originalname, 'input') : sourceImage === 'output'
        ? await put(path.join(this.directory(source.id), 'output.png'), `result-${source.id.slice(0, 8)}.png`, 'input')
        : await put(path.join(this.directory(source.id), source.input.file), source.input.originalName, 'input');
      const references = [];
      for (const file of retained) {
        const previous = source.references.find(image => image.file === file);
        references.push(await put(path.join(this.directory(source.id), file), previous.originalName, `reference-${references.length + 1}`));
      }
      for (const file of files.referenceImages || []) references.push(await put(file.path, file.originalname, `reference-${references.length + 1}`));
      let region = {};
      if (options.preserveOriginal) {
        const uploadedMask = files.editMask?.[0];
        const reuse = body.reuseMask === 'true' && !upload && sourceImage === 'input' && source?.mask;
        if (!uploadedMask && !reuse) throw fail(400, '원본 보존 모드에서는 수정할 영역을 지정해주세요.');
        const maskPath = uploadedMask?.path || path.join(this.directory(source.id), source.mask.file);
        region = await prepareRegion(path.join(directory, input.file), maskPath, directory, { ...options, multiple: selection.profile.multiple });
      }
      const job = { id, title: options.prompt.slice(0, 50), ...options, ...selection, ...region, input, references, favorite: false, status: 'loading', stage: '모델 로딩', progress: 0, step: 0, createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), finishedAt: null, logs: [], error: null };
      this.history.unshift(job);
      job.executionMode = this.runtime?.mode || 'normal';
      this.active = { job, child: null };
      this.save();
      this.changed(job, true);
      this.run(job);
      return this.view(job);
    } catch (error) {
      if (directory && !this.active) await fsp.rm(directory, { recursive: true, force: true });
      throw error;
    } finally { this.starting = false; }
  }

  run(job) {
    if (job.executionMode === 'standby') { this.runStandby(job); return; }
    let settled = false;
    const finish = (status, error = null) => {
      if (settled) return;
      settled = true;
      job.status = status;
      job.stage = { completed: '생성 완료', failed: '실행 실패', cancelled: '사용자 중단' }[status];
      job.error = error;
      job.finishedAt = new Date().toISOString();
      if (status === 'completed') job.progress = 100;
      this.active = null;
      this.save();
      this.changed(job, true);
    };
    try {
      const child = this.spawnEngine(job.engine, buildArguments(job, this.directory(job.id)), { cwd: path.dirname(job.engine), shell: false, windowsHide: true });
      this.active.child = child;
      const consume = stream => {
        let pending = '';
        stream.setEncoding('utf8');
        const line = raw => {
          this.log(job, raw);
        };
        stream.on('data', chunk => {
          pending += chunk;
          const lines = pending.split(/[\r\n]+/);
          pending = lines.pop();
          for (const item of lines) line(item);
          if (pending.length > 4000) { line(pending); pending = ''; }
        });
        stream.on('end', () => { if (pending) line(pending); });
      };
      consume(child.stdout);
      consume(child.stderr);
      child.on('error', error => finish('failed', `엔진 실행 실패: ${error.message}`));
      child.on('close', async code => {
        if (settled) return;
        if (job.cancelRequested) return finish('cancelled');
        if (code === 0 && job.preserveOriginal) {
          try {
            job.status = 'saving'; job.stage = '원본 보존 합성'; this.changed(job, true);
            await compositeRegion(job, this.directory(job.id));
          } catch (error) { return finish('failed', `원본 합성 실패: ${error.message}`); }
          if (job.cancelRequested) return finish('cancelled');
        }
        const output = path.join(this.directory(job.id), 'output.png');
        if (code === 0 && fs.existsSync(output) && fs.statSync(output).size > 8) finish('completed');
        else finish('failed', `엔진 종료 코드 ${code ?? '알 수 없음'}. ${job.logs.slice(-3).join(' ').slice(-800)}`);
      });
    } catch (error) { finish('failed', error.message); }
  }

  cancel(id) {
    if (this.active?.job.id !== id) throw fail(409, '현재 실행 중인 작업이 아닙니다.');
    const job = this.active.job;
    job.cancelRequested = true;
    if (job.executionMode === 'standby') this.runtime.cancel().catch(error => this.log(job, error.message));
    else this.active.child?.kill();
  }

  log(job, raw) {
    const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
    if (!clean) return;
    job.logs = [...job.logs.slice(-199), clean.slice(-2000)];
    const progress = job.executionMode === 'standby' && this.runtime.state.phase === 'loading' ? null : parseProgress(clean, job.steps);
    if (progress) Object.assign(job, progress, { status: 'running', stage: '이미지 생성' });
    if (job.step > 0 && /decoding|save result image/i.test(clean)) { job.status = 'saving'; job.stage = '결과 저장'; }
    this.changed(job);
  }

  async runStandby(job) {
    let status = 'completed', error = null;
    try {
      await this.runtime.generate(job, this.directory(job.id), line => this.log(job, line), () => { job.status = 'running'; job.stage = '이미지 처리'; this.changed(job, true); });
      if (!job.cancelRequested && job.preserveOriginal) {
        job.status = 'saving'; job.stage = '원본 보존 합성'; this.changed(job, true);
        await compositeRegion(job, this.directory(job.id));
      }
      const output = path.join(this.directory(job.id), 'output.png');
      if (!job.cancelRequested && (!fs.existsSync(output) || fs.statSync(output).size <= 8)) throw new Error('결과 이미지가 저장되지 않았습니다.');
    } catch (issue) { status = 'failed'; error = issue.message; }
    if (job.cancelRequested) { status = 'cancelled'; error = null; }
    job.status = status; job.stage = { completed: '생성 완료', cancelled: '사용자 중단', failed: '실행 실패' }[status];
    job.error = error; job.finishedAt = new Date().toISOString();
    if (status === 'completed') job.progress = 100;
    this.active = null; this.save(); this.changed(job, true);
  }

  update(id, body) {
    const job = this.get(id);
    if ('favorite' in body) { if (typeof body.favorite !== 'boolean') throw fail(400, '별표 값이 올바르지 않습니다.'); job.favorite = body.favorite; }
    if ('title' in body) { if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 100) throw fail(400, '이름은 1~100자로 입력하세요.'); job.title = body.title.trim(); }
    this.save();
    this.changed(job, true);
    return this.view(job);
  }

  async remove(id) {
    const job = this.get(id);
    if (this.active?.job.id === id) throw fail(409, '실행 중인 작업은 먼저 중단하세요.');
    await fsp.rm(this.directory(job.id), { recursive: true, force: true });
    this.history = this.history.filter(item => item.id !== id);
    this.save();
    this.publish('deleted', { id });
  }

  stop() { if (this.active) { this.active.job.cancelRequested = true; this.active.child?.kill(); } }
}
