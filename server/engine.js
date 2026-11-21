import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import sharp from 'sharp';
import { spawn } from 'node:child_process';
import { readJson, writeJson, fail } from './storage.js';
import { editPrompt } from './jobs.js';
import { jobProfile } from '../public/model-profiles.js';

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const keyFor = selection => JSON.stringify([selection.engine, selection.backend, ...Object.values(selection.models).map(model => model.path)]);
const serverPath = selection => path.join(path.dirname(selection.engine), process.platform === 'win32' ? 'sd-server.exe' : 'sd-server');
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

export class EngineManager {
  constructor(root, library, publish, spawnServer = spawn) {
    this.settingsPath = path.join(root, 'data', 'engine.json');
    this.library = library; this.publish = publish; this.spawnServer = spawnServer;
    this.mode = readJson(this.settingsPath, {}).mode === 'standby' ? 'standby' : 'normal';
    this.state = { phase: 'stopped', modelName: null, modelIds: [], startedAt: null, loadedAt: null, error: null, logs: [] };
  }

  view() { return { ...this.state, mode: this.mode, available: fs.existsSync(serverPath({ engine: this.library.config().engine })), pid: this.session?.child?.pid || null }; }
  update(values) { Object.assign(this.state, values); this.publish('engine', this.view()); }
  assertSelection(selection) {
    if (this.state.phase === 'stopping') throw fail(409, '모델 중지가 끝난 뒤 실행하세요.');
    if (this.session && this.session.key !== keyFor(selection)) throw fail(409, '다른 모델이 로드되어 있습니다. 모델 중지 후 새 모델을 로드하세요.');
  }
  async setMode(mode) {
    if (!['normal', 'standby'].includes(mode)) throw fail(400, '일반 또는 스탠바이 모드를 선택하세요.');
    if (this.changing) throw fail(409, '모드 변경이 끝난 뒤 다시 시도하세요.');
    this.changing = true;
    try {
      if (mode === 'normal') await this.stop();
      this.mode = mode;
      writeJson(this.settingsPath, { mode });
    } finally { this.changing = false; this.update({}); }
    return this.view();
  }

  load(selection) {
    this.assertSelection(selection);
    if (this.session) return this.session.ready;
    if (!fs.existsSync(serverPath(selection))) throw fail(400, 'sd-server 실행 파일이 없습니다. 실행 엔진 폴더를 확인하세요.');
    const session = { key: keyFor(selection), stopping: false, closed: false };
    this.session = session;
    this.update({ phase: 'loading', modelName: selection.models.model.name, modelIds: Object.values(selection.models).map(model => model.id), startedAt: new Date().toISOString(), loadedAt: null, error: null, logs: [] });
    session.ready = this.boot(session, selection).catch(error => {
      if (!session.stopping && this.session === session) {
        this.update({ phase: 'error', error: error.message, loadedAt: null });
        session.child?.kill(); this.session = null;
      }
      throw error;
    });
    return session.ready;
  }

  async boot(session, selection) {
    const port = await freePort();
    if (session.stopping) throw new Error('모델 로딩을 중지했습니다.');
    session.url = `http://127.0.0.1:${port}`;
    const args = ['--listen-ip', '127.0.0.1', '--listen-port', String(port), '--backend', selection.backend,
      '--diffusion-model', selection.models.model.path, '--vae', selection.models.vae.path,
      '--llm', selection.models.text_encoder.path,
      ...(selection.models.vision_encoder ? ['--llm_vision', selection.models.vision_encoder.path] : []),
      ...(selection.profile.modelArgs ? ['--model-args', selection.profile.modelArgs] : []), '--offload-to-cpu', '--vae-tiling'];
    session.child = this.spawnServer(serverPath(selection), args, { cwd: path.dirname(selection.engine), shell: false, windowsHide: true });
    session.exit = new Promise(resolve => {
      session.child.once('error', error => { session.error = error.message; });
      session.child.once('close', code => {
        session.closed = true;
        session.error ||= `상주 엔진 종료 코드 ${code ?? '알 수 없음'}`;
        if (!session.stopping && this.session === session) {
          this.session = null;
          this.update({ phase: 'error', loadedAt: null, error: `${session.error}. ${this.state.logs.slice(-2).join(' ').slice(-500)}` });
        }
        resolve();
      });
    });
    for (const stream of [session.child.stdout, session.child.stderr]) {
      let pending = '';
      const consume = line => {
        line = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim().slice(-2000);
        if (!line) return;
        this.state.logs = [...this.state.logs.slice(-19), line];
        this.consumer?.(line);
      };
      stream.setEncoding('utf8');
      stream.on('data', chunk => { pending += chunk; const lines = pending.split(/[\r\n]+/); pending = lines.pop(); lines.forEach(consume); if (pending.length > 4000) { consume(pending); pending = ''; } });
      stream.on('end', () => { if (pending) consume(pending); });
    }
    const deadline = Date.now() + 15 * 60 * 1000;
    while (!session.stopping && !session.closed && !session.error && Date.now() < deadline) {
      let status;
      try {
        status = await this.request(session, '/sdcpp/v1/models/status', undefined, 1000);
      } catch (error) { if (session.closed) throw error; }
      if (session.stopping || session.closed) break;
      if (status?.state === 'ready') {
        await this.warmup(session, selection, deadline);
        this.update({ phase: 'ready', loadedAt: new Date().toISOString(), error: null });
        return session;
      }
      if (status?.state === 'error') throw new Error(status.error || '모델 로딩 실패');
      await delay(300);
    }
    throw new Error(session.stopping ? '모델 로딩을 중지했습니다.' : session.error || '모델 로딩 대기 시간을 초과했습니다.');
  }

  async warmup(session, selection, deadline) {
    const profile = selection.profile;
    const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#808080' } }).png().toBuffer();
    const job = await this.request(session, '/sdcpp/v1/img_gen', {
      prompt: 'Keep the image unchanged.', width: 256, height: 256, seed: 42, batch_count: 1,
      init_image: null, ref_images: [image.toString('base64')],
      sample_params: { sample_method: 'euler', sample_steps: profile.fixedSteps ? profile.steps : 1,
        ...(profile.flowShift ? { flow_shift: profile.flowShift } : {}), ...(profile.sigmas ? { custom_sigmas: profile.sigmas } : {}), guidance: { txt_cfg: profile.cfg } },
      vae_tiling_params: { enabled: true, tile_size_w: 256, tile_size_h: 256 }, output_format: 'png', preview: 'none'
    });
    while (!session.stopping && Date.now() < deadline) {
      const result = await this.request(session, `/sdcpp/v1/jobs/${encodeURIComponent(job.id)}`);
      if (result.status === 'completed') return;
      if (result.status === 'failed' || result.status === 'cancelled') throw new Error(result.error?.message || '모델 준비 작업에 실패했습니다.');
      await delay(300);
    }
    throw new Error(session.stopping ? '모델 로딩을 중지했습니다.' : '모델 준비 대기 시간을 초과했습니다.');
  }

  async request(session, endpoint, body, timeout = 10000) {
    if (session.closed) throw new Error(session.error);
    const response = await fetch(`${session.url}${endpoint}`, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : result.error?.message || `상주 엔진 요청 실패 (${response.status})`);
    return result;
  }

  async generate(job, directory, onLine, onReady) {
    this.consumer = onLine; this.cancelRequested = false;
    let session, terminal = false;
    try {
      session = await this.load(job);
      if (job.cancelRequested || this.cancelRequested) throw new Error('작업을 중단했습니다.');
      this.update({ phase: 'generating' }); onReady();
      const refImages = await Promise.all([{ file: job.generationInput || job.input.file }, ...job.references].map(async image => (await fsp.readFile(path.join(directory, image.file))).toString('base64')));
      const profile = jobProfile(job);
      const queued = await this.request(session, '/sdcpp/v1/img_gen', {
        prompt: editPrompt(job), width: job.generationWidth || job.width, height: job.generationHeight || job.height,
        seed: job.seed, batch_count: 1, init_image: null, ref_images: refImages,
        sample_params: { sample_method: 'euler', sample_steps: job.steps, ...(profile.flowShift ? { flow_shift: profile.flowShift } : {}),
          ...(profile.sigmas ? { custom_sigmas: profile.sigmas } : {}), guidance: { txt_cfg: job.cfg ?? (job.preserveOriginal ? profile.regionCfg : profile.cfg) } },
        vae_tiling_params: { enabled: true, tile_size_w: 256, tile_size_h: 256 }, output_format: 'png', preview: 'none'
      });
      this.remoteId = queued.id;
      if (this.cancelRequested) await this.cancel();
      for (;;) {
        const result = await this.request(session, `/sdcpp/v1/jobs/${encodeURIComponent(queued.id)}`);
        if (result.status === 'completed') {
          terminal = true;
          const encoded = result.result?.images?.[0]?.b64_json;
          if (!encoded) throw new Error('상주 엔진이 결과 이미지를 반환하지 않았습니다.');
          await fsp.writeFile(path.join(directory, job.preserveOriginal ? 'generated.png' : 'output.png'), Buffer.from(encoded, 'base64'));
          return;
        }
        if (result.status === 'failed' || result.status === 'cancelled') { terminal = true; throw new Error(result.error?.message || result.error || '작업이 중단되었습니다.'); }
        await delay(300);
      }
    } catch (error) {
      if (session && !terminal && this.session === session) await this.stop();
      throw error;
    } finally {
      this.remoteId = null; this.consumer = null;
      if (session && this.session === session && !session.closed && !session.stopping) this.update({ phase: 'ready' });
    }
  }

  async cancel() {
    this.cancelRequested = true;
    if (this.state.phase === 'loading') return this.stop();
    if (this.remoteId && this.session) await this.request(this.session, `/sdcpp/v1/jobs/${encodeURIComponent(this.remoteId)}/cancel`, {});
  }

  async stop() {
    const session = this.session;
    if (session) {
      session.stopping = true;
      this.update({ phase: 'stopping' });
      session.child?.kill();
      await session.ready.catch(() => {});
      if (session.exit) await session.exit;
      if (this.session === session) this.session = null;
    }
    this.update({ phase: 'stopped', modelName: null, modelIds: [], startedAt: null, loadedAt: null, error: null });
  }

  close() { if (this.session) { this.session.stopping = true; this.session.child?.kill(); } }
}
