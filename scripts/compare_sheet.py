"""Builds one contact sheet per case: rows are seeds, columns are the original and each run's output."""
import argparse
import json
import logging
import os

from PIL import Image, ImageDraw

LOG = logging.getLogger(__name__)
TILE = 360


def _thumb(path: str) -> Image.Image:
    try:
        image = Image.open(path).convert('RGB')
    except OSError as error:
        raise RuntimeError(f'결과 이미지를 읽지 못함: {path}. 해당 실행이 끝났는지 experiments.csv를 확인하세요.') from error
    image.thumbnail((TILE, TILE))
    return image


def sheet(image: str, columns: list[tuple[str, str]], seeds: list[int], path: str) -> None:
    """columns: (label, run output folder); a missing seed output leaves the cell blank."""
    original = _thumb(image)
    width, height = original.size
    board = Image.new('RGB', (width * (len(columns) + 1), (height + 16) * len(seeds) + 16), 'white')
    draw = ImageDraw.Draw(board)
    for column, label in enumerate(['original'] + [label for label, _ in columns]):
        draw.text((column * width + 4, 2), label, fill='black')
    for row, seed in enumerate(seeds):
        y = 16 + row * (height + 16)
        board.paste(original, (0, y))
        draw.text((4, y + 2), f's{seed}', fill='red')
        for column, (_, folder) in enumerate(columns, 1):
            output = os.path.join(folder, f'output_s{seed}.png')
            if os.path.exists(output):
                board.paste(_thumb(output).resize((width, height)), (column * width, y))
    board.save(path, quality=90)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    parser = argparse.ArgumentParser()
    parser.add_argument('--configs', nargs='+', required=True, help='runner configs whose runs are grouped by image')
    parser.add_argument('--jobs', default='data/jobs')
    parser.add_argument('--sheet-dir', required=True)
    args = parser.parse_args()
    groups: dict[str, list[tuple[str, str]]] = {}
    seeds: list[int] = []
    for config_path in args.configs:
        with open(config_path, encoding='utf-8') as file:
            config = json.load(file)
        seeds = config['seeds']
        for run in config['runs']:
            groups.setdefault(run['image'], []).append((run['id'], os.path.join(args.jobs, run['hypothesis'], run['id'])))
    for image, columns in groups.items():
        columns.sort()
        name = os.path.splitext(os.path.basename(image))[0]
        sheet(image, columns, seeds, os.path.join(args.sheet_dir, f'{name}.jpg'))
        LOG.info('%s: %s', name, ', '.join(label for label, _ in columns))


if __name__ == '__main__':
    main()
