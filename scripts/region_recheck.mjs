// Re-pastes saved region-edit patches with the current server/region-edit.js and puts old and new composites side by side.
// Usage (project root): node scripts/region_recheck.mjs [out_dir]
import fs from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import { compositeRegion } from '../server/region-edit.js';

const out = process.argv[2] || 'data/region-recheck';
// Night-experiment runs (seed 42); the worker copies kept generated.png, mask.png and the crop in history.json.
const RUNS = [
  { name: 'toilet', jobs: '/BiO/hwan/ies-gpu23/data', id: 'e6145c2a-45b1-4867-b7a5-ef5761755693' },
  { name: 'hall_wide', jobs: '/BiO/hwan/ies-gpu23/data', id: 'b181fe25-9bfa-4abf-bbf6-08ad20009eeb' },
  { name: 'kitchen', jobs: '/BiO/hwan/ies-gpu23/data', id: '842be9e5-cfc1-4eb5-b6d7-6ca89823ecae' },
];
const TILE = 480;

fs.mkdirSync(out, { recursive: true });
const tiles = [];
for (const run of RUNS) {
  const job = JSON.parse(fs.readFileSync(path.join(run.jobs, 'history.json'), 'utf8')).find(item => item.id === run.id);
  if (!job?.crop) throw new Error(`${run.name}: ${run.jobs}/history.json에 ${run.id}의 crop 기록이 없음. 영역 편집 작업인지 확인하세요.`);
  const source = path.join(run.jobs, 'jobs', run.id);
  const work = path.join(out, run.name);
  fs.mkdirSync(work, { recursive: true });
  for (const file of [job.input.file, job.mask.file, 'generated.png']) fs.copyFileSync(path.join(source, file), path.join(work, file));
  const started = Date.now();
  await compositeRegion(job, work);
  console.log(`${run.name}  crop=${JSON.stringify(job.crop)}  ${Date.now() - started}ms`);
  // View: the crop plus a quarter of its size around it, so the seam and the untouched surroundings both show.
  const meta = await sharp(path.join(source, 'output.png')).metadata();
  const margin = Math.round(Math.max(job.crop.width, job.crop.height) / 4);
  const view = { left: Math.max(0, job.crop.left - margin), top: Math.max(0, job.crop.top - margin) };
  view.width = Math.min(meta.width, job.crop.left + job.crop.width + margin) - view.left;
  view.height = Math.min(meta.height, job.crop.top + job.crop.height + margin) - view.top;
  const row = [];
  for (const file of [path.join(source, job.input.file), path.join(source, 'output.png'), path.join(work, 'output.png')]) {
    row.push(await sharp(file).rotate().extract(view).resize(TILE, TILE, { fit: 'contain', background: '#fff' }).png().toBuffer());
  }
  tiles.push(row);
}
const sheet = sharp({ create: { width: TILE * 3, height: TILE * tiles.length, channels: 3, background: '#fff' } });
await sheet.composite(tiles.flatMap((row, y) => row.map((input, x) => ({ input, left: x * TILE, top: y * TILE })))).jpeg({ quality: 88 }).toFile(path.join(out, 'compare.jpg'));
console.log(`columns: original / old composite / new composite. saved ${out}/compare.jpg`);
