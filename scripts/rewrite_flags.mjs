// Finds which llama-server flag makes server/rewrite.js differ from the experiment: starts from the experiment flags
// and adds the module's extra flags one at a time, rerunning the 9 saved cases each time.
// Usage (project root, GPU 6 free): node scripts/rewrite_flags.mjs
import fs from 'node:fs';
import { spawn } from 'node:child_process';

import { rewriteRequest, rewriteResult } from '../server/rewrite.js';

const MODEL = 'models/Qwen3VL-8B-Instruct-Q4_K_M.gguf';
const PROJECTOR = 'models/mmproj-Qwen3VL-8B-Instruct-F16.gguf';
const TOILET = 'data/pic/example1/RUINO_0172_P1708233_512x768.jpg';
const PORT = 3229;
const BASE_ARGS = ['-m', MODEL, '--mmproj', PROJECTOR, '-ngl', '99', '-c', '8192', '--host', '127.0.0.1', '--port', String(PORT)];
const VARIANTS = {
  experiment: [],
  imageTokens: ['--image-max-tokens', '2048'],
  oneSlot: ['-np', '1'],
  jinjaWarmup: ['--jinja', '--no-warmup', '--no-webui'],
  module: ['--image-max-tokens', '2048', '-np', '1', '--jinja', '--no-warmup', '--no-webui'],
};

const readCases = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const cases = [
  ...readCases('notes/translations-qwen3vl-v2.json').filter(row => row.mode === 'rewriterules').map(row => ({ ...row, image: TOILET })),
  ...readCases('notes/translations-qwen3vl-general.json'),
];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function runVariant(name, extra) {
  const child = spawn('runtime/analysis/llama-server', [...BASE_ARGS, ...extra], { env: { ...process.env, CUDA_VISIBLE_DEVICES: '6' }, stdio: 'ignore' });
  const exit = new Promise(resolve => child.once('close', resolve));
  try {
    for (let i = 0; ; i++) {
      try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break; } catch { /* still loading */ }
      if (i > 240) throw new Error(`${name}: llama-server가 1분 안에 뜨지 않음. 포트 ${PORT} 사용 여부를 확인하세요.`);
      await pause(250);
    }
    const rows = [];
    for (const item of cases) {
      const body = rewriteRequest(fs.readFileSync(item.image), item.source);
      const response = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const reply = await response.json();
      const output = response.ok ? rewriteResult(reply) : `ERROR ${reply.error?.message}`;
      rows.push({ id: item.id, same: output === item.output, output });
    }
    console.log(`${name.padEnd(12)} same ${rows.filter(row => row.same).length}/${rows.length}  ${rows.map(row => (row.same ? 'O' : 'x')).join('')}`);
    return rows;
  } finally {
    child.kill();
    await exit;
  }
}

const results = {};
for (const [name, extra] of Object.entries(VARIANTS)) results[name] = await runVariant(name, extra);
fs.writeFileSync('notes/rewrite-flags.json', JSON.stringify(results, null, 2));
console.log('saved notes/rewrite-flags.json (case order:', cases.map(item => item.id).join(', '), ')');
