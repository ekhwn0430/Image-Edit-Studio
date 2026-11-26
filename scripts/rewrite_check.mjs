// Reruns the 9 rewrite experiment cases through server/rewrite.js (real llama-server) and compares with the saved outputs.
// Usage (project root): node scripts/rewrite_check.mjs [out.json]
import fs from 'node:fs';
import path from 'node:path';

import { ModelLibrary } from '../server/models.js';
import { PromptRewriter } from '../server/rewrite.js';

const root = process.cwd();
const TOILET = 'data/pic/example1/RUINO_0172_P1708233_512x768.jpg';
const out = process.argv[2] || 'notes/rewrite-check.json';

const readCases = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const cases = [
  ...readCases('notes/translations-qwen3vl-v2.json').filter(row => row.mode === 'rewriterules').map(row => ({ ...row, image: TOILET })),
  ...readCases('notes/translations-qwen3vl-general.json'),
];

// Timestamps the first successful /health so load time and answer time can be reported separately.
const realFetch = globalThis.fetch;
let readyAt = null;
globalThis.fetch = async (url, options) => {
  const response = await realFetch(url, options);
  if (String(url).endsWith('/health') && response.ok) readyAt ??= Date.now();
  return response;
};

const library = new ModelLibrary(root);
await library.scan();
const rewriter = new PromptRewriter(root, library);
console.log(rewriter.view(), 'GPU', library.config().rewriteGpu);

const rows = [];
for (const item of cases) {
  readyAt = null;
  const start = Date.now();
  let output = null;
  let error = null;
  try {
    output = await rewriter.rewrite({ path: path.join(root, item.image) }, item.source);
  } catch (issue) {
    error = issue.message;
  }
  const row = {
    id: item.id, source: item.source, same: output === item.output,
    loadSeconds: readyAt ? (readyAt - start) / 1000 : null, totalSeconds: (Date.now() - start) / 1000,
    output, saved: item.output, error,
  };
  rows.push(row);
  console.log(`${row.id}  same=${row.same}  load=${row.loadSeconds}s  total=${row.totalSeconds}s${error ? `  error=${error}` : ''}`);
}
rewriter.close();
fs.writeFileSync(out, JSON.stringify(rows, null, 2));
console.log(`same ${rows.filter(row => row.same).length}/${rows.length}, saved ${out}`);
