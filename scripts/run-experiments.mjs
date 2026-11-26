// Runs edit experiments through the web app's /api/jobs so results reflect the real pipeline.
// Usage (project root, web app running): node scripts/run-experiments.mjs scripts/experiments/experiments.json [E0 E2 ...]
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const POLL_MS = 2000;
const JOB_TIMEOUT_MS = 60 * 60 * 1000;
// Results go to data/jobs/<hypothesis>/<condition>/ so they can be browsed by hypothesis.
const OUTPUT_DIR = 'data/jobs';
const CSV_PATH = 'notes/experiments.csv';
const CSV_HEADER = ['started', 'run', 'hypothesis', 'seed', 'pass', 'steps', 'cfg', 'width', 'height', 'mask', 'prompt', 'job', 'status', 'seconds', 'output', 'toilet_gone', 'holder_gone', 'planter_ok', 'rest_kept', 'note'];

const log = message => console.error(`${new Date().toISOString()} ${message}`);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const csvCell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;

async function api(server, endpoint, options = {}) {
  let response;
  try {
    response = await fetch(`${server}${endpoint}`, options);
  } catch (error) {
    throw new Error(`웹앱 연결 실패 (${server}): ${error.message}. ./start-web.sh로 서버가 떠 있는지 확인하세요.`);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(`${endpoint} 요청 실패 (${response.status}): ${body.error || response.statusText}`);
  }
  return response;
}

async function fileBlob(file) {
  try {
    return new Blob([await fsp.readFile(file)]);
  } catch (error) {
    throw new Error(`파일을 읽을 수 없음: ${file} (${error.code}). 프로젝트 루트에서 실행했는지와 경로를 확인하세요.`);
  }
}

// One pass = one /api/jobs call. Pass 2+ edits the previous pass's output.
async function submit(setup, run, seed, prompt, previousJob) {
  const form = new FormData();
  form.append('prompt', prompt);
  form.append('width', String(run.width ?? setup.width));
  form.append('height', String(run.height ?? setup.height));
  form.append('steps', String(run.steps ?? setup.steps));
  form.append('seed', String(seed));
  form.append('sizeMode', 'manual');
  if (run.cfg !== undefined) form.append('cfg', String(run.cfg));
  const masked = !!run.mask && !previousJob;
  form.append('preserveOriginal', String(masked));
  if (masked) form.append('editMask', await fileBlob(run.mask), 'mask.png');
  if (previousJob) {
    form.append('sourceJobId', previousJob);
    form.append('sourceImage', 'output');
  } else {
    const image = run.image ?? setup.image;
    form.append('mainImage', await fileBlob(image), path.basename(image));
  }
  const response = await api(setup.server, '/api/jobs', { method: 'POST', body: form });
  return (await response.json()).id;
}

async function waitFor(server, jobId) {
  const deadline = Date.now() + JOB_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const state = await (await api(server, '/api/state')).json();
    const job = state.history.find(item => item.id === jobId);
    if (!job) throw new Error(`작업 ${jobId}가 히스토리에서 사라졌습니다. 웹 UI에서 삭제됐는지 확인하세요.`);
    if (!['loading', 'running', 'saving'].includes(job.status)) return job;
    await delay(POLL_MS);
  }
  throw new Error(`작업 ${jobId}가 ${JOB_TIMEOUT_MS / 60000}분 안에 끝나지 않았습니다. 웹 UI에서 진행 상태를 확인하세요.`);
}

function appendCsv(row) {
  if (!fs.existsSync(CSV_PATH)) fs.writeFileSync(CSV_PATH, `${CSV_HEADER.join(',')}\n`);
  fs.appendFileSync(CSV_PATH, `${CSV_HEADER.map(key => csvCell(row[key])).join(',')}\n`);
}

async function runOne(setup, run, seed) {
  const prompts = Array.isArray(run.prompt) ? run.prompt : [run.prompt];
  const folder = path.join(OUTPUT_DIR, run.hypothesis ?? '', run.id);
  await fsp.mkdir(folder, { recursive: true });
  const recordPath = path.join(folder, 'condition.json');
  const earlier = JSON.parse(await fsp.readFile(recordPath, 'utf8').catch(() => '{"passes":[]}')).passes;
  const done = earlier.filter(row => row.seed === seed && row.status === 'completed');
  if (done.length === prompts.length) {
    log(`${run.id} seed=${seed} 이미 결과가 있어 건너뜀`);
    return;
  }
  const passes = earlier.filter(row => row.seed !== seed);
  let previousJob = null;
  for (const [index, prompt] of prompts.entries()) {
    const pass = index + 1;
    const started = new Date();
    const jobId = await submit(setup, run, seed, prompt, previousJob);
    log(`${run.id} seed=${seed} pass=${pass}/${prompts.length} job=${jobId}`);
    const job = await waitFor(setup.server, jobId);
    const seconds = Math.round((Date.now() - started.getTime()) / 1000);
    const suffix = prompts.length > 1 ? `_p${pass}` : '';
    let output = '';
    if (job.status === 'completed') {
      output = path.join(folder, `output_s${seed}${suffix}.png`);
      const image = await api(setup.server, `/media/${jobId}/output.png`);
      await fsp.writeFile(output, Buffer.from(await image.arrayBuffer()));
    }
    const row = {
      started: started.toISOString(), run: run.id, hypothesis: run.hypothesis, seed, pass, steps: run.steps ?? setup.steps, cfg: run.cfg ?? 'profile',
      width: run.width ?? setup.width, height: run.height ?? setup.height, mask: run.mask && pass === 1 ? run.mask : '',
      prompt, job: jobId, status: job.status, seconds, output, note: job.error || ''
    };
    appendCsv(row);
    passes.push(row);
    await fsp.writeFile(recordPath, JSON.stringify({ id: run.id, hypothesis: run.hypothesis, description: run.description, image: run.image ?? setup.image, passes }, null, 2));
    log(`${run.id} seed=${seed} pass=${pass} ${job.status} ${seconds}s ${job.error || output}`);
    if (job.status !== 'completed') return;
    previousJob = jobId;
  }
}

async function main() {
  const [setupPath, ...only] = process.argv.slice(2);
  if (!setupPath) throw new Error('실험 설정 파일을 지정하세요. 예: node scripts/run-experiments.mjs scripts/experiments/experiments.json E0 E2');
  const setup = JSON.parse(await fsp.readFile(setupPath, 'utf8'));
  const runs = only.length ? setup.runs.filter(run => only.includes(run.id)) : setup.runs;
  const missing = only.filter(id => !setup.runs.some(run => run.id === id));
  if (missing.length) throw new Error(`설정 파일에 없는 실험 ID: ${missing.join(', ')}`);
  for (const run of runs) {
    for (const seed of run.seeds ?? setup.seeds) await runOne(setup, run, seed);
  }
  log(`끝. 결과 표: ${CSV_PATH}, 이미지: ${OUTPUT_DIR}/`);
}

main().catch(error => {
  log(error.message);
  process.exitCode = 1;
});
