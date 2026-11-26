"""Checks whether Qwen Image 2.1 Turbo (Qwen3-VL text encoder) follows Korean edit requests without the rewrite step."""
import argparse
import json
import logging
import os
import subprocess
import time
from pathlib import Path

LOG = logging.getLogger(__name__)

MODELS = Path('models')
TOILET = 'data/pic/example1/RUINO_0172_P1708233.jpg'
OUT = Path('data/jobs/turbo-korean')
# Same arguments the web app builds for the qwen21-turbo profile (server/jobs.js), without --offload-to-cpu.
ENGINE = [
    'runtime/cuda/sd-cli', '--backend', 'diffusion=cuda0,te=cuda1,vae=cuda1',
    '--diffusion-model', str(MODELS / 'qwen-image-2.1-turbo-Q4_K_M.gguf'),
    '--vae', str(MODELS / 'qwen_image_2.1_vae_bf16.safetensors'),
    '--llm', str(MODELS / 'Qwen3VL-8B-Instruct-Q4_K_M.gguf'),
    '--llm_vision', str(MODELS / 'mmproj-Qwen3VL-8B-Instruct-F16.gguf'),
    '--cfg-scale', '1', '--sampling-method', 'euler', '--sigmas', 'qwen-image-2.1-turbo',
    '--vae-tiling', '--steps', '8', '--width', '512', '--height', '768',
]


def load_cases() -> list[dict]:
    """Korean and rewritten prompts for the three toilet requests and the three removals from the general test."""
    cases = []
    toilet = [row for row in json.load(open('notes/translations-qwen3vl-v2.json', encoding='utf-8')) if row['mode'] == 'rewriterules']
    for row in toilet:
        cases.append({'id': row['id'].replace('qwen_rewriterules_', 'toilet_'), 'image': TOILET, 'ko': row['source'], 'qwen3': row['output']})
    general = json.load(open('notes/translations-qwen3vl-general.json', encoding='utf-8'))
    for row in general:
        if row['id'] in ('g0143_hall', 'g0047_kitchen', 'g0168_vanity'):
            cases.append({'id': row['id'], 'image': row['image'], 'ko': row['source'], 'qwen3': row['output']})
    return cases


def run_one(case: dict, mode: str, seed: int, gpus: str) -> float:
    folder = OUT / f"{case['id']}_{mode}"
    folder.mkdir(parents=True, exist_ok=True)
    output = folder / f'output_s{seed}.png'
    if output.exists():
        return 0.0
    command = ['nice', '-n', '10', *ENGINE, '--seed', str(seed), '-r', case['image'], '-p', case[mode], '-o', str(output)]
    start = time.time()
    with open(folder / f'log_s{seed}.txt', 'w', encoding='utf-8') as log:
        result = subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, env={**os.environ, 'CUDA_VISIBLE_DEVICES': gpus})
    if result.returncode != 0 or not output.exists():
        raise RuntimeError(f"{folder.name} s{seed} 실패 (exit {result.returncode}). {folder}/log_s{seed}.txt를 확인하세요.")
    (folder / 'condition.json').write_text(json.dumps({**case, 'mode': mode, 'prompt': case[mode]}, ensure_ascii=False, indent=2), encoding='utf-8')
    return time.time() - start


def main() -> None:
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    parser = argparse.ArgumentParser()
    parser.add_argument('--gpus', default='4,5')
    parser.add_argument('--seeds', default='42,7')
    parser.add_argument('--only', help='comma-separated case ids')
    args = parser.parse_args()
    cases = load_cases()
    if args.only:
        cases = [case for case in cases if case['id'] in args.only.split(',')]
    for seed in [int(value) for value in args.seeds.split(',')]:
        for case in cases:
            for mode in ('ko', 'qwen3'):
                seconds = run_one(case, mode, seed, args.gpus)
                LOG.info('%s %s s%d %.0fs', case['id'], mode, seed, seconds)


if __name__ == '__main__':
    main()
