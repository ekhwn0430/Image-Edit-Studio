"""Turns Korean edit instructions into English with Qwen2.5-VL on llama-server: plain translation, or a rewrite that also looks at the photo."""
import argparse
import base64
import json
import logging
import urllib.error
import urllib.request

LOG = logging.getLogger(__name__)

SOURCES = {
    'holder': '휴지걸이 지워줘',
    'both': '변기와 휴지걸이 지워줘',
    'full': '변기와 휴지걸이 지우고 미니 화단 추가해줘',
}
# Kept generic on purpose: the same instructions must work for any photo and request, not just this bathroom.
TRANSLATE_SYSTEM = (
    'You translate image editing instructions written in Korean into English. '
    'Output only the English instruction, nothing else.'
)
REWRITE_SYSTEM = (
    'You turn a user\'s image editing request, written in any language, into one precise English instruction '
    'for an image editing model. Look at the photo. For each object to remove, name it clearly and say where it is '
    'and what it looks like. Say what should fill the removed area so it matches the surrounding surfaces. '
    'For each object to add, say what it is, how big it is, and exactly where it goes. '
    'End by saying that everything else in the photo stays unchanged. '
    'Output only the instruction as one paragraph, nothing else.'
)
# v1 above put a new fixture where the holder was and moved the pot onto the holder spot, so these add the missing limits.
TRANSLATE_PHOTO_SYSTEM = (
    'You translate image editing instructions written in Korean into English. '
    'Look at the photo only to name each mentioned object with the right English word. '
    'Do not add objects, steps or locations that the user did not mention. '
    'Output only the English instruction, nothing else.'
)
REWRITE_RULES_SYSTEM = REWRITE_SYSTEM + (
    ' Rules: only remove or add what the user asked for. '
    'A removed area is filled with the surrounding surfaces only, never with a new object, unless the user asked for that. '
    'If the user said where to add an object, keep that place. If not, choose one natural spot in the open area and name it.'
)


def _chat(server: str, system: str, content: list[dict]) -> str:
    body = json.dumps({
        'messages': [{'role': 'system', 'content': system}, {'role': 'user', 'content': content}],
        'temperature': 0,
        'max_tokens': 256,
    }).encode()
    request = urllib.request.Request(f'{server}/v1/chat/completions', data=body, headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            return json.load(response)['choices'][0]['message']['content'].strip()
    except urllib.error.URLError as error:
        raise RuntimeError(f'llama-server 요청 실패 ({server}): {error}. 서버가 떠 있는지와 --mmproj 지정 여부를 확인하세요.') from error


def _image_part(path: str) -> dict:
    try:
        with open(path, 'rb') as file:
            encoded = base64.b64encode(file.read()).decode()
    except OSError as error:
        raise RuntimeError(f'이미지를 읽을 수 없음: {path} ({error}). 경로를 확인하세요.') from error
    return {'type': 'image_url', 'image_url': {'url': f'data:image/jpeg;base64,{encoded}'}}


def convert_all(server: str, image: str) -> list[dict[str, str]]:
    """Returns one row per (source, mode) pair."""
    photo = _image_part(image)
    rows = []
    for key, text in SOURCES.items():
        outputs = (
            ('translate', _chat(server, TRANSLATE_SYSTEM, [{'type': 'text', 'text': text}])),
            ('translatephoto', _chat(server, TRANSLATE_PHOTO_SYSTEM, [photo, {'type': 'text', 'text': text}])),
            ('rewrite', _chat(server, REWRITE_SYSTEM, [photo, {'type': 'text', 'text': text}])),
            ('rewriterules', _chat(server, REWRITE_RULES_SYSTEM, [photo, {'type': 'text', 'text': text}])),
        )
        for mode, output in outputs:
            LOG.info('%s_%s: %s -> %s', mode, key, text, output)
            rows.append({'id': f'qwen_{mode}_{key}', 'source': text, 'mode': mode, 'output': output})
    return rows


# Sequential runs lost the planter spot once the toilet was gone, so later steps must not point at removed objects.
SPLIT_SYSTEM = REWRITE_RULES_SYSTEM.replace(
    'Output only the instruction as one paragraph, nothing else.',
    'Split the request into steps, one action per step, removals first. Each step is one precise English instruction. '
    'Describe every position by things that are still visible after the earlier steps (walls, floor, window, sink), '
    'never by an object an earlier step removed. Output only a JSON list of step strings, nothing else.',
)


def convert_cases(server: str, cases: list[dict], split: bool = False) -> list[dict]:
    """Rewrites each {id, image, source} case with the rules prompt; with split, output is a list of step instructions."""
    system = SPLIT_SYSTEM if split else REWRITE_RULES_SYSTEM
    rows = []
    for case in cases:
        output = _chat(server, system, [_image_part(case['image']), {'type': 'text', 'text': case['source']}])
        if split:
            try:
                output = json.loads(output[output.index('['):output.rindex(']') + 1])
            except ValueError as error:
                raise RuntimeError(f"{case['id']} 단계 목록을 JSON으로 읽지 못함: {output[:200]}") from error
        LOG.info('%s: %s -> %s', case['id'], case['source'], output)
        rows.append({**case, 'mode': 'split' if split else 'rewriterules', 'output': output})
    return rows


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    parser = argparse.ArgumentParser()
    parser.add_argument('--server', default='http://127.0.0.1:3221')
    parser.add_argument('--image', default='data/pic/example1/RUINO_0172_P1708233_512x768.jpg')
    parser.add_argument('--cases', help='JSON list of {id, image, source}; replaces the built-in bathroom sentences')
    parser.add_argument('--split', action='store_true', help='with --cases: one instruction per step for sequential runs')
    parser.add_argument('--out', default='notes/translations-qwenvl.json')
    args = parser.parse_args()
    if args.cases:
        with open(args.cases, encoding='utf-8') as file:
            rows = convert_cases(args.server, json.load(file), args.split)
    else:
        rows = convert_all(args.server, args.image)
    with open(args.out, 'w', encoding='utf-8') as file:
        json.dump(rows, file, ensure_ascii=False, indent=2)
    LOG.info('saved %s', args.out)


if __name__ == '__main__':
    main()
