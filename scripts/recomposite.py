"""Re-pastes saved edit results into the original with hard or feathered box masks, to test H5 seams without new generations."""
import argparse
import csv
import json
import logging
import os

import numpy as np
from PIL import Image, ImageDraw

from make_masks import box_rects

LOG = logging.getLogger(__name__)
WORK = 1536  # long side used for compositing and sheets; seams show at this size and full-res arrays are slow
FEATHER = 0.10  # ramp width outside each box, as a share of the box's long side; stays inside the 15% crop padding
# Full-edit folder per photo with the same prompt as its region-edit runs.
FULL = {
    'b0172_toilet': 'data/jobs/H1/qwen3_rewriterules_both',
    'b0143_hall': 'data/jobs/general/g0143_hall_qwen3',
    'b0047_kitchen': 'data/jobs/general/g0047_kitchen_qwen3',
    'b0168_vanity': 'data/jobs/general/g0168_vanity_qwen3',
    'b0184_bath': 'data/jobs/general/g0184_bath_qwen3',
}
# Region-edit runs: (photo, run id, the jobs folder of the server that ran it).
REGION_RUNS = [
    ('b0172_toilet', 'h5_auto_toilet', '/BiO/hwan/ies-gpu23/data/jobs'),
    ('b0143_hall', 'h5_auto_hall', '/BiO/hwan/ies-gpu23/data/jobs'),
    ('b0047_kitchen', 'h5_auto_kitchen', '/BiO/hwan/ies-gpu23/data/jobs'),
    ('b0168_vanity', 'h5_auto_vanity', '/BiO/hwan/ies-gpu23/data/jobs'),
    ('b0184_bath', 'h5_auto_bath', '/BiO/hwan/ies-gpu23/data/jobs'),
    ('b0172_toilet', 'h5b_cfg25_toilet', 'data/jobs'),
    ('b0143_hall', 'h5b_wide_hall', '/BiO/hwan/ies-gpu23/data/jobs'),
    ('b0047_kitchen', 'h5b_cfg25_kitchen', '/BiO/hwan/ies-gpu23/data/jobs'),
    ('b0184_bath', 'h5b_wide_bath', '/BiO/hwan/ies-gpu45/data/jobs'),
    ('b0172_toilet', 'h5b_notile_toilet', 'data/jobs'),
]
REGION_MODES = ('hard', 'soft', 'matched')
FULL_MODES = ('full', 'full_hard', 'full_soft')


def _alphas(rects: list[tuple[int, int, int, int]], size: tuple[int, int]) -> tuple[np.ndarray, np.ndarray]:
    """Hard mask and a mask that ramps from 1 at each box edge to 0 at FEATHER outside it."""
    ys, xs = np.mgrid[0:size[1], 0:size[0]]
    hard = np.zeros((size[1], size[0]), np.float32)
    soft = np.zeros_like(hard)
    for x1, y1, x2, y2 in rects:
        dx = np.maximum(np.maximum(x1 - xs, xs - x2), 0)
        dy = np.maximum(np.maximum(y1 - ys, ys - y2), 0)
        distance = np.hypot(dx, dy)
        ramp = max(2.0, FEATHER * max(x2 - x1, y2 - y1))
        hard = np.maximum(hard, (distance == 0).astype(np.float32))
        soft = np.maximum(soft, np.clip(1 - distance / ramp, 0, 1))
    return hard, soft


def _crops(worker_jobs: str, jobs: dict[str, str], original: tuple[int, int], size: tuple[int, int]) -> dict[str, tuple[int, int, int, int]]:
    """Reads the crop each job really used from the server history, scaled from the original photo to the working size."""
    history_path = os.path.join(os.path.dirname(worker_jobs), 'history.json')
    with open(history_path, encoding='utf-8') as file:
        history = {job['id']: job.get('crop') for job in json.load(file)}
    sx, sy = size[0] / original[0], size[1] / original[1]
    crops = {}
    for seed, job in jobs.items():
        crop = history.get(job)
        if not crop:
            raise KeyError(f'{job}: {history_path}에 잘라낸 영역 기록이 없음. 영역 편집으로 실행한 작업인지 확인하세요.')
        crops[seed] = (round(crop['left'] * sx), round(crop['top'] * sy), round((crop['left'] + crop['width']) * sx), round((crop['top'] + crop['height']) * sy))
    return crops


def _blend(base: np.ndarray, layer: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    return (base * (1 - alpha[..., None]) + layer * alpha[..., None]).round().clip(0, 255).astype(np.uint8)


def _h5_jobs(csv_path: str, run: str) -> dict[str, str]:
    with open(csv_path, encoding='utf-8') as file:
        return {row['seed']: row['job'] for row in csv.DictReader(file) if row['run'] == run and row['status'] == 'completed'}


def _ring(hard: np.ndarray, crop: tuple[int, int, int, int]) -> np.ndarray:
    region = np.zeros_like(hard, bool)
    region[crop[1]:crop[3], crop[0]:crop[2]] = True
    return region & (hard == 0)


def _match_tone(original: np.ndarray, layer: np.ndarray, hard: np.ndarray, crop: tuple[int, int, int, int]) -> np.ndarray:
    """Shifts the patch per channel so its ring around the boxes has the original's mean colour (fixes a brighter or tinted patch)."""
    ring = _ring(hard, crop)
    shift = original[ring].mean(axis=0) - layer[ring].mean(axis=0)
    matched = original.copy()
    matched[crop[1]:crop[3], crop[0]:crop[2]] = layer[crop[1]:crop[3], crop[0]:crop[2]] + shift
    return matched


def _ring_gap(original: np.ndarray, layer: np.ndarray, hard: np.ndarray, crop: tuple[int, int, int, int]) -> float:
    """Mean abs difference just outside the boxes (inside the crop); a large value means the pasted patch's tone drifted."""
    ring = _ring(hard, crop)
    return float(np.abs(original[ring].astype(np.int16) - layer[ring]).mean())


def _load(case: dict) -> tuple[Image.Image, tuple[int, int]]:
    image = Image.open(case['image']).convert('RGB')
    original = image.size
    image.thumbnail((WORK, WORK))
    return image, original


def full_composites(case: dict, out_root: str) -> None:
    """Pastes the full-edit result into the original with the hard and the feathered box mask."""
    image, _ = _load(case)
    original = np.asarray(image, np.float32)
    hard, soft = _alphas(box_rects(case, *image.size), image.size)
    for name in sorted(os.listdir(FULL[case['id']])):
        if not name.startswith('output_s'):
            continue
        layer = np.asarray(Image.open(os.path.join(FULL[case['id']], name)).convert('RGB').resize(image.size, Image.LANCZOS), np.float32)
        outputs = {'full': layer.astype(np.uint8), 'full_hard': _blend(original, layer, hard), 'full_soft': _blend(original, layer, soft)}
        for mode, pixels in outputs.items():
            folder = os.path.join(out_root, f'{case["id"]}_{mode}')
            os.makedirs(folder, exist_ok=True)
            Image.fromarray(pixels).save(os.path.join(folder, name))


def region_composites(case: dict, run: str, worker_jobs: str, csv_path: str, out_root: str) -> list[dict]:
    """Re-pastes each saved region patch hard, feathered, and feathered after tone matching; returns tone gaps around the boxes."""
    image, size = _load(case)
    original = np.asarray(image, np.float32)
    hard, soft = _alphas(box_rects(case, *image.size), image.size)
    jobs = _h5_jobs(csv_path, run)
    crops = _crops(worker_jobs, jobs, size, image.size)
    rows = []
    for seed, job in sorted(jobs.items()):
        crop = crops[seed]
        patch_path = os.path.join(worker_jobs, job, 'generated.png')
        try:
            patch = Image.open(patch_path).convert('RGB').resize((crop[2] - crop[0], crop[3] - crop[1]), Image.LANCZOS)
        except OSError as error:
            raise RuntimeError(f'{run} s{seed}: 생성 조각을 읽지 못함 ({patch_path}). 워커 폴더를 확인하세요.') from error
        layer = original.copy()
        layer[crop[1]:crop[3], crop[0]:crop[2]] = np.asarray(patch, np.float32)
        outputs = {'hard': _blend(original, layer, hard), 'soft': _blend(original, layer, soft),
                   'matched': _blend(original, _match_tone(original, layer, hard, crop), soft)}
        for mode, pixels in outputs.items():
            folder = os.path.join(out_root, f'{run}_{mode}')
            os.makedirs(folder, exist_ok=True)
            Image.fromarray(pixels).save(os.path.join(folder, f'output_s{seed}.png'))
        rows.append({'run': run, 'seed': seed, 'gap': _ring_gap(original, layer, hard, crop)})
    return rows


def sheet(case: dict, run: str, out_root: str, path: str, tile: int = 320) -> None:
    """Rows are seeds; columns are the original, the region run pasted hard and soft, and the full edit as is, hard and soft."""
    image, _ = _load(case)
    rects = box_rects(case, *image.size)
    left, top = min(r[0] for r in rects), min(r[1] for r in rects)
    right, bottom = max(r[2] for r in rects), max(r[3] for r in rects)
    margin = round(0.65 * max(right - left, bottom - top))
    view = (max(0, left - margin), max(0, top - margin), min(image.width, right + margin), min(image.height, bottom + margin))
    columns = [f'{run}_{mode}' for mode in REGION_MODES] + [f'{case["id"]}_{mode}' for mode in FULL_MODES]
    seeds = sorted(name[8:-4] for name in os.listdir(os.path.join(out_root, columns[0])))
    scale = tile / max(view[2] - view[0], view[3] - view[1])
    width, height = round((view[2] - view[0]) * scale), round((view[3] - view[1]) * scale)
    board = Image.new('RGB', (width * (len(columns) + 1), (height + 16) * len(seeds) + 16), 'white')
    draw = ImageDraw.Draw(board)
    for column, label in enumerate(['original'] + [f'region_{mode}' for mode in REGION_MODES] + list(FULL_MODES)):
        draw.text((column * width + 4, 2), label, fill='black')
    for row, seed in enumerate(seeds):
        y = 16 + row * (height + 16)
        board.paste(image.crop(view).resize((width, height)), (0, y))
        draw.text((4, y + 2), f's{seed}', fill='red')
        for column, folder in enumerate(columns, 1):
            board.paste(Image.open(os.path.join(out_root, folder, f'output_s{seed}.png')).crop(view).resize((width, height)), (column * width, y))
    board.save(path, quality=90)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    parser = argparse.ArgumentParser()
    parser.add_argument('--boxes', default='notes/boxes-qwen3vl.json')
    parser.add_argument('--csv', default='notes/experiments.csv')
    parser.add_argument('--runs', nargs='*', help='region run ids to process (default: all in REGION_RUNS)')
    parser.add_argument('--out', default='data/recomposite')  # not data/jobs/<hypothesis>: the runner writes there
    parser.add_argument('--sheet-dir', required=True)
    args = parser.parse_args()
    with open(args.boxes, encoding='utf-8') as file:
        cases = {case['id']: case for case in json.load(file)}
    for case_id in FULL:
        if not os.path.isdir(os.path.join(args.out, f'{case_id}_full_soft')):
            full_composites(cases[case_id], args.out)
    for case_id, run, worker_jobs in REGION_RUNS:
        if args.runs and run not in args.runs:
            continue
        for row in region_composites(cases[case_id], run, worker_jobs, args.csv, args.out):
            LOG.info('%s s%s 박스 밖 톤 차이 %.1f', row['run'], row['seed'], row['gap'])
        sheet(cases[case_id], run, args.out, os.path.join(args.sheet_dir, f'{run}.jpg'))

if __name__ == '__main__':
    main()
