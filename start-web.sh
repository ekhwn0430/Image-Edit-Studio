#!/usr/bin/env bash
# Linux(SSH 서버)용 웹앱 실행 스크립트. 사용법: ./start-web.sh  (GPU 지정: GPU=1 ./start-web.sh)
set -euo pipefail
cd "$(dirname "$0")"
source /BiO/anaconda3/etc/profile.d/conda.sh
conda activate imgedit
export CUDA_VISIBLE_DEVICES="${GPU:-0}"
exec node server/index.js
