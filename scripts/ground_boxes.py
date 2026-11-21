"""Asks Qwen3-VL on llama-server for boxes around the objects an edit request removes, and saves them with a preview."""
import argparse
import base64
import io
import json
import logging
import re
import urllib.error
import urllib.request

from PIL import Image, ImageDraw

LOG = logging.getLogger(__name__)

# Qwen3-VL reports boxes on a 0-1000 grid relative to the image, so the preview can be drawn at any size.
GRID = 1000
GROUND_SYSTEM = (
    'You locate objects in a photo for an image editing tool. Read the user\'s editing request, find every object '
    'it asks to remove or replace, and output only a JSON list like '
    '[{"label": "toilet", "bbox_2d": [x1, y1, x2, y2]}] with coordinates on a 0-1000 grid relative to the image. '
    'Include the whole object with its shadow and fittings. '
    # Region edits only touch boxed areas, so an object to add needs a box where it will stand.
    'For each object the request adds, also output a box for the area it will occupy once added, '
    'with a label starting with "add: ". Output nothing else.'
)


def _chat(server: str, image: Image.Image, text: str) -> str:
    buffer = io.BytesIO()
    image.save(buffer, format='JPEG', quality=92)
    photo = {'type': 'image_url', 'image_url': {'url': 'data:image/jpeg;base64,' + base64.b64encode(buffer.getvalue()).decode()}}
    body = json.dumps({
        'messages': [{'role': 'system', 'content': GROUND_SYSTEM}, {'role': 'user', 'content': [photo, {'type': 'text', 'text': text}]}],
        'temperature': 0,
        'max_tokens': 256,
    }).encode()
    request = urllib.request.Request(f'{server}/v1/chat/completions', data=body, headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            return json.load(response)['choices'][0]['message']['content'].strip()
    except urllib.error.URLError as error:
        raise RuntimeError(f'llama-server 요청 실패 ({server}): {error}. 서버와 --mmproj 지정을 확인하세요.') from error


def _parse(reply: str) -> list[dict]:
    match = re.search(r'\[.*\]', reply, re.S)
    if not match:
        raise ValueError(f'박스 JSON을 찾지 못함: {reply[:200]}')
    return json.loads(match.group(0))


def ground(server: str, case: dict, size: int) -> dict:
    """Returns the case with boxes in grid units; the photo is shrunk to `size` on its long side before sending."""
    image = Image.open(case['image']).convert('RGB')
    image.thumbnail((size, size))
    reply = _chat(server, image, case['source'])
    LOG.info('%s: %s', case['id'], reply)
    return {**case, 'reply': reply, 'boxes': _parse(reply)}


def preview(case: dict, path: str) -> None:
    image = Image.open(case['image']).convert('RGB')
    image.thumbnail((768, 768))
    draw = ImageDraw.Draw(image)
    for box in case['boxes']:
        x1, y1, x2, y2 = (v / GRID * (image.width if i % 2 == 0 else image.height) for i, v in enumerate(box['bbox_2d']))
        draw.rectangle([x1, y1, x2, y2], outline=(255, 0, 0), width=3)
        draw.text((x1 + 4, y1 + 4), box['label'], fill=(255, 0, 0))
    image.save(path)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    parser = argparse.ArgumentParser()
    parser.add_argument('--server', default='http://127.0.0.1:3222')
    parser.add_argument('--cases', required=True, help='JSON list of {id, image, source}')
    parser.add_argument('--out', required=True)
    parser.add_argument('--preview-dir', required=True)
    parser.add_argument('--size', type=int, default=768)
    args = parser.parse_args()
    with open(args.cases, encoding='utf-8') as file:
        cases = json.load(file)
    rows = []
    for case in cases:
        try:
            row = ground(args.server, case, args.size)
        except ValueError as error:
            LOG.warning('%s 건너뜀: %s', case['id'], error)
            continue
        preview(row, f"{args.preview_dir}/{case['id']}.jpg")
        rows.append(row)
    with open(args.out, 'w', encoding='utf-8') as file:
        json.dump(rows, file, ensure_ascii=False, indent=2)
    LOG.info('saved %s', args.out)


if __name__ == '__main__':
    main()
