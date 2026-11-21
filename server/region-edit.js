import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fail } from './storage.js';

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
  const softened = await sharp(alpha, { raw: { width: info.width, height: info.height, channels: 1 } }).blur(1).greyscale().raw().toBuffer();
  const { data: generated, info: patchInfo } = await sharp(path.join(directory, 'generated.png')).resize(job.crop.width, job.crop.height, { fit: 'fill' }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let y = 0; y < job.crop.height; y++) {
    for (let x = 0; x < job.crop.width; x++) {
      const pixel = (y + job.crop.top) * info.width + x + job.crop.left;
      if (!alpha[pixel]) continue;
      // Feather inward only: an unselected pixel always remains byte-for-byte unchanged.
      const opacity = Math.min(alpha[pixel], softened[pixel]) / 255;
      const destination = pixel * info.channels;
      const patch = (y * job.crop.width + x) * patchInfo.channels;
      for (let channel = 0; channel < info.channels; channel++) source[destination + channel] = Math.round(source[destination + channel] * (1 - opacity) + generated[patch + channel] * opacity);
    }
  }
  await sharp(source, { raw: info }).png().toFile(path.join(directory, 'output.png'));
}
