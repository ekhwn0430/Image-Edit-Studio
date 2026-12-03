import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

import { compositeRegion, prepareRegion } from '../server/region-edit.js';

const testsDirectory = path.dirname(fileURLToPath(import.meta.url));
let directory;

before(() => { directory = fs.mkdtempSync(path.join(testsDirectory, '.tmp-region-')); });
after(() => fs.rmSync(directory, { recursive: true, force: true }));

// RGBA image whose pixel colour comes from paint(x, y) -> [r, g, b, a].
async function image(file, width, height, paint) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels.set(paint(x, y), (y * width + x) * 4);
  }
  await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toFile(path.join(directory, file));
}

const maskRect = (file, width, height, rect) => image(file, width, height, (x, y) => {
  const painted = x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;
  return painted ? [255, 0, 0, 255] : [0, 0, 0, 0];
});

async function pixel(file, x, y) {
  const { data, info } = await sharp(path.join(directory, file)).raw().toBuffer({ resolveWithObject: true });
  return [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
}

const requested = { width: 512, height: 512, multiple: 16 };

describe('prepareRegion crop', () => {
  test('widens a thin mask until the short side is 75% of the long side', async () => {
    await image('input.png', 400, 400, () => [100, 100, 100, 255]);
    await maskRect('thin.png', 400, 400, { left: 190, top: 100, width: 20, height: 200 });
    const { crop } = await prepareRegion(path.join(directory, 'input.png'), path.join(directory, 'thin.png'), directory, requested);
    assert.ok(crop.width >= Math.round(crop.height * 0.75) - 1, JSON.stringify(crop));
    assert.ok(crop.left >= 0 && crop.left + crop.width <= 400);
    assert.ok(crop.left < 190 && crop.left + crop.width > 210, 'the mask stays inside the widened crop');
  });

  test('pushes a widened crop back inside the photo when the mask touches its edge', async () => {
    await maskRect('edge.png', 400, 400, { left: 0, top: 100, width: 15, height: 200 });
    const { crop } = await prepareRegion(path.join(directory, 'input.png'), path.join(directory, 'edge.png'), directory, requested);
    assert.equal(crop.left, 0);
    assert.ok(crop.width >= Math.round(crop.height * 0.75) - 1, JSON.stringify(crop));
  });

  test('keeps a near-square crop as before (15% padding only)', async () => {
    await maskRect('square.png', 400, 400, { left: 150, top: 150, width: 100, height: 90 });
    const { crop } = await prepareRegion(path.join(directory, 'input.png'), path.join(directory, 'square.png'), directory, requested);
    assert.deepEqual(crop, { left: 134, top: 134, width: 132, height: 122 });
  });
});

describe('compositeRegion', () => {
  const crop = { left: 50, top: 50, width: 100, height: 100 };
  const mask = { left: 80, top: 80, width: 40, height: 40 };
  const job = { input: { file: 'base.png' }, mask: { file: 'mask.png' }, crop };

  before(async () => {
    await image('base.png', 200, 200, () => [100, 100, 100, 255]);
    await maskRect('mask.png', 200, 200, mask);
  });

  test('shifts a patch that came out 50 brighter back to the original tone', async () => {
    // Ring 150 against the original 100, inside 200: the 50 shift should leave the ring at 100 and the inside at 150.
    await image('generated.png', 100, 100, (x, y) => (x >= 30 && x < 70 && y >= 30 && y < 70 ? [200, 200, 200, 255] : [150, 150, 150, 255]));
    await compositeRegion(job, directory);
    assert.deepEqual(await pixel('output.png', 100, 100), [150, 150, 150]);
    assert.deepEqual(await pixel('output.png', 78, 100), [100, 100, 100]);
    assert.deepEqual(await pixel('output.png', 10, 10), [100, 100, 100]);
  });

  test('fades the patch out over 10% of the mask box outside the mask', async () => {
    // Left of the crop is 50, right is 150: the ring averages to the original 100, so there is no tone shift.
    await image('generated.png', 100, 100, x => (x < 50 ? [50, 50, 50, 255] : [150, 150, 150, 255]));
    await compositeRegion(job, directory);
    const near = (await pixel('output.png', 120, 100))[0];  // 1px outside the mask (feather width 4px)
    const middle = (await pixel('output.png', 122, 100))[0];
    const beyond = (await pixel('output.png', 125, 100))[0];
    assert.ok(near > middle && middle > beyond, `${near} ${middle} ${beyond}`);
    assert.equal(beyond, 100);
    assert.equal((await pixel('output.png', 119, 100))[0], 150);
  });

  test('pastes the patch as is when the mask covers the whole crop', async () => {
    await maskRect('full.png', 200, 200, { left: 0, top: 0, width: 200, height: 200 });
    await image('generated.png', 200, 200, () => [30, 60, 90, 255]);
    await compositeRegion({ ...job, mask: { file: 'full.png' }, crop: { left: 0, top: 0, width: 200, height: 200 } }, directory);
    assert.deepEqual(await pixel('output.png', 0, 0), [30, 60, 90]);
    assert.deepEqual(await pixel('output.png', 199, 199), [30, 60, 90]);
  });
});
