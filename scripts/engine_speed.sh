#!/usr/bin/env bash
# Measures sd-cli seconds per step for the Qwen Edit 2511 set while changing one engine option at a time.
# Usage (project root, GPUs in GPUS free): GPUS=2,3,4 scripts/engine_speed.sh [out_dir]
set -euo pipefail
GPUS="${GPUS:-2,3,4}"
OUT="${1:-data/engine-speed}"
mkdir -p "$OUT"
M=models
COMMON=(--diffusion-model $M/qwen-image-edit-2511-Q4_K_S.gguf --vae $M/qwen_image_vae.safetensors
  --llm $M/Qwen2.5-VL-7B-Instruct.Q4_K_M.gguf --llm_vision $M/Qwen2.5-VL-7B-Instruct.mmproj-Q8_0.gguf
  --model-args qwen_image_zero_cond_t=true --cfg-scale 2.5 --sampling-method euler --flow-shift 3
  --steps 4 --width 512 --height 768 --seed 42 --vae-tiling
  -r data/pic/example1/RUINO_0172_P1708233_512x768.jpg
  -p "Remove the toilet paper holder mounted on the right wall, just below the window sill, and fill the space with the surrounding gray tiled wall surface. Everything else in the photo stays unchanged.")

run() {
  local name=$1 visible=$2; shift 2
  local start=$SECONDS
  CUDA_VISIBLE_DEVICES=$visible nice -n 10 runtime/cuda/sd-cli "${COMMON[@]}" "$@" -o "$OUT/$name.png" > "$OUT/$name.log" 2>&1 || echo "$name failed, see $OUT/$name.log"
  local steps
  steps=$(grep -oE '[0-9.]+s/it|[0-9.]+it/s' "$OUT/$name.log" | tail -1 || true)
  echo "$name  wall=$((SECONDS - start))s  last_rate=$steps  $(grep -oE 'sampling completed, taking [0-9.]+s' "$OUT/$name.log" | tail -1)"
}

first=${GPUS%%,*}
two=$(echo "$GPUS" | cut -d, -f1,2)
run current     "$two"  --backend "diffusion=cuda0&cuda1,te=cuda1,vae=cuda1" --offload-to-cpu
run no_offload  "$two"  --backend "diffusion=cuda0&cuda1,te=cuda1,vae=cuda1"
run te_own_gpu  "$GPUS" --backend "diffusion=cuda0&cuda1,te=cuda2,vae=cuda2"
run te_own_gpu_offload "$GPUS" --backend "diffusion=cuda0&cuda1,te=cuda2,vae=cuda2" --offload-to-cpu
echo "single GPU baseline skipped ($first): known 100-200 s/step in spec.md"
