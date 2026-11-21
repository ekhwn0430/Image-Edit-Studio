"""Translates Korean edit instructions with a llama-server translation model and saves them for edit experiments."""
import argparse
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
TARGETS = {'en': 'English', 'zh': 'Chinese'}


def _complete(server: str, prompt: str) -> str:
    # Seed-X has no chat template; it expects a raw prompt ending with the target language tag.
    body = json.dumps({'prompt': prompt, 'temperature': 0, 'n_predict': 128, 'cache_prompt': False}).encode()
    request = urllib.request.Request(f'{server}/completion', data=body, headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return json.load(response)['content'].strip()
    except urllib.error.URLError as error:
        raise RuntimeError(f'llama-server 요청 실패 ({server}): {error}. 서버가 떠 있는지와 포트를 확인하세요.') from error


def translate_all(server: str) -> list[dict[str, str]]:
    """Returns one row per (source, target language) pair."""
    rows = []
    for key, text in SOURCES.items():
        for lang, name in TARGETS.items():
            prompt = f'Translate the following Korean sentence into {name}:\n{text} <{lang}>'
            output = _complete(server, prompt)
            LOG.info('%s_%s: %s -> %s', key, lang, text, output)
            rows.append({'id': f'{key}_{lang}', 'source': text, 'lang': lang, 'prompt': prompt, 'output': output})
    return rows


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    parser = argparse.ArgumentParser()
    parser.add_argument('--server', default='http://127.0.0.1:3220')
    parser.add_argument('--out', default='notes/translations-seedx.json')
    args = parser.parse_args()
    rows = translate_all(args.server)
    with open(args.out, 'w', encoding='utf-8') as file:
        json.dump(rows, file, ensure_ascii=False, indent=2)
    LOG.info('saved %s', args.out)


if __name__ == '__main__':
    main()
