"""Turns Qwen3-VL boxes into edit masks (H5) and box-filled photos (H7) for the experiment runner."""
import argparse
import json
import logging
import os

from PIL import Image, ImageDraw, ImageFilter

LOG = logging.getLogger(__name__)
GRID = 1000
PAD = 0.02  # share of the image size added around each box so shadows and fittings fall inside


def box_rects(case: dict, width: int, height: int) -> list[tuple[int, int, int, int]]:
    rects = []
    for box in case['boxes']:
        x1, y1, x2, y2 = box['bbox_2d']
        rects.append((max(0, int((x1 / GRID - PAD) * width)), max(0, int((y1 / GRID - PAD) * height)),
                      min(width, int((x2 / GRID + PAD) * width)), min(height, int((y2 / GRID + PAD) * height))))
    return rects


def make_mask(case: dict, path: str, long_side: int = 900) -> None:
    """Saves an RGBA mask (painted area = opaque red), the same format the web UI brush produces."""
    width, height = Image.open(case['image']).size
    scale = long_side / max(width, height)
    size = (round(width * scale), round(height * scale))
    mask = Image.new('RGBA', size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(mask)
    for rect in box_rects(case, *size):
        draw.rectangle(rect, fill=(255, 0, 0, 255))
    mask.save(path)


def prefill(case: dict, path: str, long_side: int = 1536, rounds: int = 60) -> None:
    """Hides the boxed objects by repeatedly blurring only inside the boxes, so the fill comes from the edges inward."""
    image = Image.open(case['image']).convert('RGB')
    image.thumbnail((long_side, long_side))
    area = Image.new('L', image.size, 0)
    draw = ImageDraw.Draw(area)
    for rect in box_rects(case, *image.size):
        draw.rectangle(rect, fill=255)
    filled = image.copy()
    for _ in range(rounds):
        filled.paste(filled.filter(ImageFilter.BoxBlur(12)), mask=area)
    filled.save(path, quality=95)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    parser = argparse.ArgumentParser()
    parser.add_argument('--boxes', default='notes/boxes-qwen3vl.json')
    parser.add_argument('--mask-dir', default='data/pic/example1/masks')
    parser.add_argument('--fill-dir', default='data/pic/example1/prefill')
    args = parser.parse_args()
    os.makedirs(args.fill_dir, exist_ok=True)
    with open(args.boxes, encoding='utf-8') as file:
        cases = json.load(file)
    for case in cases:
        make_mask(case, f"{args.mask_dir}/auto_{case['id']}.png")
        prefill(case, f"{args.fill_dir}/{case['id']}.jpg")
        LOG.info('%s: mask and prefill saved', case['id'])


if __name__ == '__main__':
    main()
