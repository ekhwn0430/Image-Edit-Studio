"""Fills Qwen3-VL box areas with big-lama (TorchScript) instead of the edit model, for removal-only requests."""
import argparse
import json
import logging
import os

import numpy as np
import torch
from PIL import Image

from make_masks import box_rects

LOG = logging.getLogger(__name__)
WORK = 1536  # same working size as recomposite.py so sheets line up
CONTEXT = 0.5  # margin around the boxes, as a share of their long side; LaMa copies texture from what it can see
MAX_INPUT = 1024  # long side fed to LaMa; it was trained at 256 and stays stable up to about this size
THREADS = 8  # shared lab server: torch would otherwise take every core


def _crop(rects: list[tuple[int, int, int, int]], size: tuple[int, int]) -> tuple[int, int, int, int]:
    left, top = min(r[0] for r in rects), min(r[1] for r in rects)
    right, bottom = max(r[2] for r in rects), max(r[3] for r in rects)
    margin = round(CONTEXT * max(right - left, bottom - top))
    return max(0, left - margin), max(0, top - margin), min(size[0], right + margin), min(size[1], bottom + margin)


def _inpaint(model: torch.jit.ScriptModule, image: Image.Image, mask: Image.Image) -> Image.Image:
    # big-lama wants sides divisible by 8, RGB and mask in 0..1, NCHW.
    width, height = image.size
    extra = ((0, -height % 8), (0, -width % 8))
    # Edge padding, not zeros: LaMa treats padded pixels as known context, and black ones bled into a hole at the photo border.
    rgb = np.pad(np.asarray(image, np.float32) / 255, extra + ((0, 0),), mode='edge')
    hole = np.pad((np.asarray(mask) > 0).astype(np.float32), extra, mode='edge')
    with torch.inference_mode():
        out = model(torch.from_numpy(rgb).permute(2, 0, 1)[None], torch.from_numpy(hole)[None, None])
    pixels = (out[0].permute(1, 2, 0).numpy() * 255).clip(0, 255).astype(np.uint8)
    return Image.fromarray(pixels[:height, :width])


def fill(model: torch.jit.ScriptModule, case: dict) -> Image.Image:
    """Returns the photo at WORK size with every box filled by LaMa from the surrounding area."""
    image = Image.open(case['image']).convert('RGB')
    image.thumbnail((WORK, WORK))
    rects = box_rects(case, *image.size)
    crop = _crop(rects, image.size)
    mask = Image.new('L', image.size, 0)
    for x1, y1, x2, y2 in rects:
        mask.paste(255, (x1, y1, x2, y2))
    part, hole = image.crop(crop), mask.crop(crop)
    scale = min(1.0, MAX_INPUT / max(part.size))
    small = (round(part.width * scale), round(part.height * scale))
    filled = _inpaint(model, part.resize(small, Image.LANCZOS), hole.resize(small, Image.NEAREST)).resize(part.size, Image.LANCZOS)
    result = image.copy()
    result.paste(filled, crop[:2], hole)
    return result


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', default='models/lama/big-lama.pt')
    parser.add_argument('--boxes', nargs='+', required=True, help='box files from ground_boxes.py')
    parser.add_argument('--cases', nargs='+', required=True, help='case ids to fill')
    parser.add_argument('--out', default='data/lama')
    args = parser.parse_args()
    torch.set_num_threads(THREADS)
    try:
        model = torch.jit.load(args.model, map_location='cpu').eval()
    except (OSError, RuntimeError) as error:
        raise RuntimeError(f'LaMa 모델을 불러오지 못함: {args.model} ({error}). 파일 경로와 크기(약 206MB)를 확인하세요.') from error
    cases = {}
    for path in args.boxes:
        with open(path, encoding='utf-8') as file:
            cases.update({case['id']: case for case in json.load(file)})
    os.makedirs(args.out, exist_ok=True)
    for case_id in args.cases:
        fill(model, cases[case_id]).save(os.path.join(args.out, f'{case_id}.png'))
        LOG.info('%s: saved', case_id)


if __name__ == '__main__':
    main()
