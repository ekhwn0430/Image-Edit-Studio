import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fail } from './storage.js';

const WIDEN = 0.75;  // shortest crop side as a share of the longest
const FEATHER = 0.10;  // blend width outside the mask as a share of the mask box's long side; stays inside the 15% padding

function grow(start, length, target, limit) {
  const size = Math.min(target, limit);
  return [Math.min(Math.max(0, start - Math.round((size - length) / 2)), limit - size), size];
}

// Approximate distance from each pixel to the nearest painted one: two chamfer passes (1 straight, 1.414 diagonal).
function maskDistance(inside, width, height) {
  const distance = new Float32Array(width * height).fill(Infinity);
  inside.forEach((painted, index) => { if (painted) distance[index] = 0; });
  const relax = (index, x, y, dx, dy, cost) => {
    if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) return;
    distance[index] = Math.min(distance[index], distance[index + dy * width + dx] + cost);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      relax(index, x, y, -1, 0, 1); relax(index, x, y, 0, -1, 1); relax(index, x, y, -1, -1, Math.SQRT2); relax(index, x, y, 1, -1, Math.SQRT2);
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const index = y * width + x;
      relax(index, x, y, 1, 0, 1); relax(index, x, y, 0, 1, 1); relax(index, x, y, 1, 1, Math.SQRT2); relax(index, x, y, -1, 1, Math.SQRT2);
    }
  }
  return distance;
}

async function maskAlpha(mask, width, height) {
  const metadata = await sharp(mask).metadata();
  if (metadata.format !== 'png' || !metadata.hasAlpha) throw fail(400, '수정 영역은 투명 배경 PNG 마스크여야 합니다.');
  return sharp(mask).resize(width, height, { fit: 'fill', kernel: 'nearest' }).ensureAlpha().extractChannel('alpha').raw().toBuffer();
}

export async function prepareRegion(input, mask, directory, requested) {
  const { data, info } = await sharp(input).rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = await maskAlpha(mask, info.width, info.height);
  let left = info.width, top = info.height, right = -1, bottom = -1;
  for (let index = 0; index < alpha.length; index++) {
    if (!alpha[index]) continue;
    const x = index % info.width, y = Math.floor(index / info.width);
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  if (right < 0) throw fail(400, '수정할 영역을 브러시로 칠해주세요.');
  const padding = Math.max(16, Math.round(Math.max(right - left + 1, bottom - top + 1) * 0.15));
  const crop = { left: Math.max(0, left - padding), top: Math.max(0, top - padding) };
  crop.width = Math.min(info.width, right + padding + 1) - crop.left;
  crop.height = Math.min(info.height, bottom + padding + 1) - crop.top;
  // A thin crop (a door seen edge-on) leaves the model a sliver with no room around it (notes/edit-quality.md H5c).
  const shortest = Math.round(Math.max(crop.width, crop.height) * WIDEN);
  if (crop.width < shortest) [crop.left, crop.width] = grow(crop.left, crop.width, shortest, info.width);
  if (crop.height < shortest) [crop.top, crop.height] = grow(crop.top, crop.height, shortest, info.height);
  await sharp(data, { raw: info }).extract(crop).png().toFile(path.join(directory, 'edit-input.png'));
  if (path.resolve(mask) !== path.resolve(directory, 'mask.png')) await fs.copyFile(mask, path.join(directory, 'mask.png'));
  const longest = Math.max(crop.width, crop.height);
  const scale = Math.min(longest, 1536, Math.max(requested.width, requested.height)) / longest;
  const multiple = requested.multiple || 16;
  const align = value => Math.max(64, Math.round(value / multiple) * multiple);
  return {
    mask: { file: 'mask.png', originalName: '수정 영역' }, crop,
    generationInput: 'edit-input.png', generationWidth: align(crop.width * scale), generationHeight: align(crop.height * scale),
    outputWidth: info.width, outputHeight: info.height
  };
}

export async function compositeRegion(job, directory) {
  const { data: source, info } = await sharp(path.join(directory, job.input.file)).rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = await maskAlpha(path.join(directory, job.mask.file), info.width, info.height);
  const { data: generated, info: patchInfo } = await sharp(path.join(directory, 'generated.png')).resize(job.crop.width, job.crop.height, { fit: 'fill' }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { left, top, width, height } = job.crop;
  const sourceAt = (x, y) => ((y + top) * info.width + x + left) * info.channels;
  const patchAt = (x, y) => (y * width + x) * patchInfo.channels;
  const inside = new Uint8Array(width * height);
  let boxLeft = width, boxTop = height, boxRight = -1, boxBottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!alpha[(y + top) * info.width + x + left]) continue;
      inside[y * width + x] = 1;
      boxLeft = Math.min(boxLeft, x); boxRight = Math.max(boxRight, x); boxTop = Math.min(boxTop, y); boxBottom = Math.max(boxBottom, y);
    }
  }
  // Tone match: move the patch so the unpainted ring inside the crop has the original's mean colour.
  const sums = [0, 0, 0];
  let ring = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (inside[y * width + x]) continue;
      ring++;
      for (let channel = 0; channel < 3; channel++) sums[channel] += source[sourceAt(x, y) + channel] - generated[patchAt(x, y) + channel];
    }
  }
  const shift = sums.map(sum => ring ? sum / ring : 0);
  // Feather outward so the seam fades over FEATHER of the mask box instead of showing as a hard edge.
  const feather = Math.max(2, FEATHER * Math.max(boxRight - boxLeft + 1, boxBottom - boxTop + 1));
  const distance = maskDistance(inside, width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const opacity = Math.max(0, 1 - distance[y * width + x] / feather);
      if (!opacity) continue;
      const destination = sourceAt(x, y), patch = patchAt(x, y);
      for (let channel = 0; channel < 3; channel++) {
        const matched = Math.min(255, Math.max(0, generated[patch + channel] + shift[channel]));
        source[destination + channel] = Math.round(source[destination + channel] * (1 - opacity) + matched * opacity);
      }
    }
  }
  await sharp(source, { raw: info }).png().toFile(path.join(directory, 'output.png'));
}
