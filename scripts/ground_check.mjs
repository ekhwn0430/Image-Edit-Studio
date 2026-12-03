// Asks the web module (server/rewrite.js ground, real llama-server) for boxes on the experiment cases and compares them with the saved boxes.
// Usage (project root): node scripts/ground_check.mjs [out.json]
import fs from 'node:fs';
import path from 'node:path';

import { ModelLibrary } from '../server/models.js';
import { PromptRewriter } from '../server/rewrite.js';

const root = process.cwd();
const out = process.argv[2] || 'notes/ground-check.json';
// boxes-qwen3vl.json (11-16 night) was made before the "add: " sentence joined the prompt; the method file (11-17) used today's prompt.
const FILES = ['notes/boxes-qwen3vl-method.json', 'notes/boxes-qwen3vl.json'];

const area = ([x1, y1, x2, y2]) => Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
function iou(a, b) {
  const inter = area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
  return inter / (area(a) + area(b) - inter);
}
// Best overlap for each saved box among the new boxes; 1 means the same box.
const overlaps = (saved, found) => saved.map(box => Math.max(0, ...found.map(item => iou(box.bbox_2d, item.box))));

const library = new ModelLibrary(root);
await library.scan();
const rewriter = new PromptRewriter(root, library);
console.log(rewriter.view(), 'GPU', library.config().rewriteGpu);

const rows = [];
for (const file of FILES) {
  for (const item of JSON.parse(fs.readFileSync(file, 'utf8'))) {
    const start = Date.now();
    let boxes = null;
    let error = null;
    try {
      boxes = await rewriter.ground({ path: path.join(root, item.image) }, item.source);
    } catch (issue) {
      error = issue.message;
    }
    const iou = boxes ? overlaps(item.boxes, boxes).map(value => Math.round(value * 100) / 100) : null;
    const row = { file, id: item.id, seconds: (Date.now() - start) / 1000, count: [item.boxes.length, boxes?.length ?? null], iou, boxes, saved: item.boxes, error };
    rows.push(row);
    console.log(`${row.id}  boxes saved/new=${row.count.join('/')}  iou=${JSON.stringify(iou)}  ${row.seconds}s${error ? `  error=${error}` : ''}`);
  }
}
rewriter.close();
fs.writeFileSync(out, JSON.stringify(rows, null, 2));
console.log(`saved ${out}`);
