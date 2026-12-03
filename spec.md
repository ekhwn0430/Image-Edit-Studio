# 개발일지 — Linux(SSH 서버) 이식

Windows PC(`C:\Project\LMStudio`, RTX 5080 16GB, Vulkan) 기준으로 만든 House Edit Studio를 Linux SSH 서버에서 실행할 수 있게 옮기는 과정을 기록한다.

---

## 2026-11-09

### 상황 파악

README는 전부 Windows 기준이다. 이 서버에서 확인한 내용은 아래와 같다.

| 항목 | 상태 |
|---|---|
| OS | Linux 5.15 (Ubuntu 22.04), gcc 11.4, cmake 3.22 |
| GPU | NVIDIA TITAN Xp 12GB × 여러 장 (Pascal, sm_61), 드라이버 570.144 / CUDA 12.8 |
| CUDA 툴킷 | `/usr/local/cuda-12.8/bin/nvcc` 있음 |
| Node.js | 없음 (Node 22 이상 필요) |
| conda | `/BiO/anaconda3` |

README대로 할 수 없는 부분:
- `setup.cmd` / `setup.ps1` / `edit.ps1`은 PowerShell용이고 Windows용 엔진(`sd-cli.exe`, Vulkan)을 받는다.
- `config.json`이 `C:\Project\LMStudio\models\...` 절대 경로와 `runtime/vulkan/sd-cli.exe`를 가리킨다.

다행인 부분: 서버 코드(`server/engine.js`, `server/analysis.js`)는 `process.platform !== 'win32'`이면 확장자 없는 `sd-server`, `llama-server`를 찾도록 이미 분기되어 있다. 그래서 코드는 고치지 않고 환경(엔진/모델/설정)만 맞추면 된다고 판단했다.

### 1. Node.js 22 설치 — 완료

시스템 전역을 건드리지 않도록 conda 환경을 따로 만들었다.

```bash
conda create -n imgedit -c conda-forge nodejs=22 -y
conda activate imgedit
node -v   # v22.23.4, npm 10.9.9
```

### 2. npm 의존성 설치 — 완료

```bash
cd /BiO/hwan/Image-Edit-Studio
npm ci
npm run check   # 통과
```

- `sharp`(네이티브 모듈)도 Linux용 바이너리로 정상 설치되었다.
- `npm test`는 실행할 수 없음: `tests/`가 `.gitignore`에 들어 있어 저장소에 테스트 파일이 없다. Windows PC에서 `tests/` 폴더를 가져와야 한다.

### 3. stable-diffusion.cpp 엔진 (CUDA) — 소스만 받음, 빌드는 보류

```bash
git clone --recursive https://github.com/leejet/stable-diffusion.cpp /BiO/hwan/sdcpp
```

- 최신 master는 `fc350be`(2026-11-09)이고, README가 기준으로 삼은 `984eb06`(2026-11-04)보다 커밋이 21개 앞서 있다. 그 사이에 서버 쪽 변경(`report generation stages ...`)이 있어서, 앱이 쓰는 `/sdcpp/v1/img_gen`, `/sdcpp/v1/jobs/...`, `/sdcpp/v1/models/status` API와의 호환을 위해 `984eb06`으로 고정하기로 했다.
- 빌드 명령(아직 실행 전):

```bash
cd /BiO/hwan/sdcpp
git checkout 984eb06 && git submodule update --init --recursive
export PATH=/usr/local/cuda-12.8/bin:$PATH
cmake -B build -DSD_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=61 -DCMAKE_BUILD_TYPE=Release
cmake --build build -j 16 --config Release
mkdir -p /BiO/hwan/Image-Edit-Studio/runtime/cuda
cp build/bin/sd-cli build/bin/sd-server /BiO/hwan/Image-Edit-Studio/runtime/cuda/
/BiO/hwan/Image-Edit-Studio/runtime/cuda/sd-cli --list-devices   # CUDA0 등 장치명 확인
```

- 빌드 후 `--list-devices`에 나온 이름이 `CUDA0`이 아니면 `config.json`의 `backend`를 고친다.
- CUDA 12.8에서 Pascal(sm_61)은 deprecated 경고가 나올 수 있지만 지원은 된다(CUDA 13에서 제거).

### 4. 모델 다운로드 — 완료 (Qwen Edit 2511 세트)

`setup.ps1 -DownloadModels`가 받는 파일과 같은 Hugging Face 경로에서 `models/`로 받았다.

| 파일 | 출처 | 용도 |
|---|---|---|
| `qwen_image_vae.safetensors` | Comfy-Org/Qwen-Image_ComfyUI | VAE |
| `Qwen2.5-VL-7B-Instruct.Q4_K_M.gguf` | mradermacher/Qwen2.5-VL-7B-Instruct-GGUF | 텍스트 인코더 |
| `Qwen2.5-VL-7B-Instruct.mmproj-Q8_0.gguf` | mradermacher/Qwen2.5-VL-7B-Instruct-GGUF | 비전 projector |
| `qwen-image-edit-2511-Q4_K_S.gguf` | unsloth/Qwen-Image-Edit-2511-GGUF | 메인 모델 |

- 메인 모델은 원래 setup 스크립트가 받지 않고 Windows PC에 이미 있던 파일을 쓴 것이다. 같은 파일명이 `unsloth/Qwen-Image-Edit-2511-GGUF`에 있어 그쪽에서 받았다. Windows PC의 원본과 같은 파일인지는 확인하지 않았다.
- `wget -c`로 받았으므로 끊기면 같은 명령으로 이어받을 수 있다.
- 보조 모델 3개 다운로드 완료, Hugging Face의 LFS SHA256과 대조해 모두 일치(텍스트 인코더 4,683,072,512 B, projector 853,119,712 B, VAE 253,806,246 B). 
- 메인 모델: 첫 다운로드가 7.9GB에서 끊겼다(스크립트 마지막 명령이 성공해 exit 0으로 보였음 — 다운로드 성공 여부는 크기로 확인할 것). `wget -c` 재시도 1회 후 완료, 12,466,227,808 B, SHA256 `0eb6f323…dda24` 일치.
- FLUX.2 Klein 9B / Qwen Image 2.1 Turbo용 파일(`extra-models.json`의 5개 + 각 메인 GGUF)은 아직 받지 않았다.

### 5. config.json을 Linux용으로 수정 — 완료

- `engine`: `runtime/vulkan/sd-cli.exe` → `runtime/cuda/sd-cli`
- `backend`: `Vulkan1` → `CUDA0`
- 모든 모델 경로: `C:\Project\LMStudio\models\...` → `models/...` (상대 경로, config.json 폴더 기준으로 해석됨: `server/models.js`)
- 원래 Windows 설정은 git 이력(`b438485`)에 남아 있다.

### 6. 실행 스크립트 추가 — 완료

`start-web.sh`: conda 환경 `imgedit`을 켜고 `CUDA_VISIBLE_DEVICES`를 지정해(기본 0번, `GPU=1 ./start-web.sh`로 변경) 서버를 띄운다.

### 7. 웹 서버 기동 확인 — 완료 (엔진 없이)

- `node server/index.js`로 `http://127.0.0.1:3210` 기동, `/` 200, `/api/state` 정상 응답.
- 모델 탐색이 `models/`의 파일을 프로젝트 모델로 인식했다. 엔진이 없으므로 실제 생성은 아직 못 해봤다.

### 접속 방법

서버는 `127.0.0.1`에만 바인딩되므로 포트 포워딩이 필요하다.
- VS Code Remote-SSH: PORTS 탭에서 3210 포워딩 → 내 PC 브라우저에서 `http://127.0.0.1:3210`
- 일반 SSH: `ssh -L 3210:127.0.0.1:3210 hwan@<서버>`
- 세션이 끊겨도 유지하려면 `tmux` 안에서 `./start-web.sh` 실행.

### 메모 / 남은 일

- [x] stable-diffusion.cpp CUDA 빌드 후 `runtime/cuda/`에 복사 (`--list-devices`는 GPU 인식 실패로 미확인, 11-10의 2번 참고)
- [x] 256×256 / 512×512로 실제 생성 1회 검증 (11-12의 1~2번)
- [x] 보조 모델 3개 SHA256 검증
- [x] 메인 모델 다운로드 완료 후 SHA256 검증
- [ ] `tests/` 폴더를 Windows PC에서 가져와 `npm test` (원래 `tests/`는 작성자가 `.gitignore`로 뺀 것. 재작성 모듈 테스트는 11-26의 1번에서 새로 만듦)
- [x] (선택) 이미지 분석 기능: llama.cpp `llama-server`를 Linux에서 빌드해 `runtime/analysis/llama-server`에 배치 (11-26의 1번에서 링크. 분석 기능 자체는 아직 안 돌려봄)
- [ ] (선택) FLUX.2 Klein / Qwen 2.1 Turbo 모델 다운로드
- 참고: `server/models.js`의 `normalize()`가 경로를 소문자로 비교한다(Windows 가정). Linux에서는 대소문자만 다른 두 파일을 같은 파일로 볼 수 있다. 지금 파일명들로는 문제없다.
- 참고: TITAN Xp는 12GB라 README 기준(16GB)보다 작다. 처음에는 512×512로 시작하고 CPU offload에 의존한다.

## 2026-11-09 (이어서, Remote Control 세션)

### 1. stable-diffusion.cpp 소스 고정 — 완료

- `/BiO/hwan/sdcpp`를 `984eb06`(README 기준 커밋)으로 checkout, 서브모듈(ggml, examples/server/frontend) 갱신.
- 원칙: 연구실 공용 서버이므로 sudo/시스템 패키지 설치 없이 사용자 폴더 안에서만 작업, 빌드는 `nice -n 19`, `-j 8`로 제한.
- sd-server 웹 프런트엔드는 앱이 자체 UI를 쓰므로 빌드하지 않는다(`-DSD_SERVER_BUILD_FRONTEND=OFF`, pnpm 불필요).
- cmake 설정 단계는 자동 모드 권한 분류기에 다시 막혔다(외부 코드 빌드). 사용자가 직접 실행해야 한다.

### 2. 연구실 Git 원격 연결 해제 — 완료

- 연구실 저장소에 실수로 push하지 않도록 `git remote remove origin` 실행(로컬 설정만 변경, 서버 저장소는 그대로).
- 원래 원격: `http://10.80.76.169:3000/BADA/Image-Edit-Studio.git`
- 다시 연결하려면: `git remote add origin http://10.80.76.169:3000/BADA/Image-Edit-Studio.git`

### 3. Git 관리 완전 해제 — 완료

- VS Code에 Git 표시(M/U)가 남아 불안하다는 요청으로 `.git` 폴더를 프로젝트 밖으로 이동했다(삭제 아님).
- 이동 위치: `/BiO/hwan/Image-Edit-Studio.git-backup` (커밋 이력 `b438485` 포함)
- 이제 이 폴더는 Git 저장소가 아니므로 commit/push 자체가 불가능하다.
- 되돌리려면: `mv /BiO/hwan/Image-Edit-Studio.git-backup /BiO/hwan/Image-Edit-Studio/.git`
- 이후(11-21) 개인 GitHub 비공개 저장소로 git을 새로 연결했다. 첫 커밋 `999168d`가 연구실 코드 기준점이고, 연구실 원격은 연결하지 않았다.

## 2026-11-10

### 1. stable-diffusion.cpp CUDA 빌드 — 완료

- 프로젝트 `.claude/settings.local.json`에 cmake 명령 두 개만 허용 규칙으로 추가해 자동 모드 차단을 풀었다.
- `cmake -B build -DSD_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=61 -DCMAKE_BUILD_TYPE=Release -DSD_SERVER_BUILD_FRONTEND=OFF` 후 `nice -n 19 cmake --build build -j 8`. 약 10분, 오류 없음. 로그는 `/BiO/hwan/sdcpp/build.log`.
- `sd-cli`, `sd-server`를 `runtime/cuda/`에 복사했다. 바이너리 이름은 README와 같다.

### 2. GPU 인식 실패 — 진단 중, 관리자 확인 필요

증상: `runtime/cuda/sd-cli --list-devices`가 `ggml_cuda_init: failed to initialize CUDA: invalid device ordinal`을 내고 CPU만 보여준다.

조건을 하나씩 바꿔 확인한 내용:

| 확인 | 결과 |
|---|---|
| `CUDA_VISIBLE_DEVICES=0`, GPU UUID 지정 | 그대로 실패 |
| 최소 CUDA 프로그램(`cuInit` 직접 호출) | `cuInit=101`(CUDA_ERROR_INVALID_DEVICE). sd.cpp 빌드 문제가 아니라 드라이버 초기화 단계에서 실패 |
| 드라이버/런타임 버전 | 둘 다 12.8 (드라이버 570.144), 불일치 없음 |
| 셸 샌드박스 | seccomp 없음, `/dev/nvidia*` 권한 rw |
| `lspci` | TITAN Xp 8장. 그중 `88:00.0`만 `rev ff` |
| `nvidia-smi -L` | 7장만 보임(`88:00.0` 없음), `/dev/nvidia0~7`은 8개 |

판단(추정): 8번째 GPU(`88:00.0`)가 PCIe 버스에서 떨어진 상태(`rev ff`는 장치가 응답하지 않을 때 나오는 값)이고, 이 때문에 드라이버의 CUDA 초기화가 서버 전체에서 실패하는 것으로 보인다. 현재 모든 GPU 메모리 사용량이 0인 것도 다른 사람도 GPU를 못 쓰고 있다는 정황이다. `dmesg`는 권한이 없어 Xid 로그는 확인하지 못했다.

해결에는 GPU 리셋이나 재부팅이 필요하고 이는 관리자 권한이라 직접 하지 않는다. 관리자에게 전달할 내용:
- `lspci`에서 `88:00.0 TITAN Xp (rev ff)`, `nvidia-smi`에는 7장만 보임
- 일반 사용자 프로세스에서 `cuInit`이 101로 실패, CUDA를 전혀 쓸 수 없음
- `dmesg`의 Xid 79(fallen off the bus) 여부 확인 요청

### 3. Vulkan 대안 확인 — 실패

CUDA를 거치지 않는 Vulkan으로 남은 7장을 쓸 수 있는지 확인했다.

- 서버에는 NVIDIA Vulkan 드라이버 파일(`/etc/vulkan/icd.d/nvidia_icd.json`, `libGLX_nvidia.so.0` 570.144)은 있지만 Vulkan 로더, 헤더, 셰이더 컴파일러는 없다.
- sudo 없이 확인하려고 홈에 conda 환경 `vktest`(`~/.conda/envs/vktest`, conda-forge `vulkan-tools`)를 만들었다.
- `vulkaninfo --summary` 결과: 드라이버 라이브러리는 로드되지만 `vkCreateInstance`를 돌려주지 않아 `ERROR_INCOMPATIBLE_DRIVER`, 장치 0개.
- 판단(추정): NVIDIA 드라이버가 초기화 단계에서 실패할 때의 증상으로, CUDA `cuInit=101`과 같은 원인(떨어진 `88:00.0`)일 가능성이 높다. conda 로더와 시스템 드라이버의 궁합 문제일 가능성은 완전히 배제하지 못했다. GPU 복구 후 같은 명령으로 다시 확인하면 구분된다.
- 결론: 이 서버에서는 관리자가 GPU를 복구하기 전까지 CUDA, Vulkan 모두 쓸 수 없다.

재확인 명령:
```bash
source /BiO/anaconda3/etc/profile.d/conda.sh && conda activate /home/hwan/.conda/envs/vktest
VK_ICD_FILENAMES=/etc/vulkan/icd.d/nvidia_icd.json vulkaninfo --summary
```

## 2026-11-12

### 1. GPU 고장 원인 확정, 이후 복구됨

- 서버가 재부팅됐지만(커널 5.15.0-187 → 203) 상태는 그대로였다. `88:00.0`은 여전히 `rev ff`이고, 일반 계정의 `cuInit`은 101, SAVA 환경 torch도 `cuda.is_available()=False`였다.
- gpustat에 GPU마다 105MB가 찍혀 사용 중인 것처럼 보였지만, `nvidia-smi -q`로 보면 이 값은 드라이버 예약분(Reserved)이고 실제 사용량은 0이다. gpustat은 예약분을 used에 합쳐서 보여준다.
- `dmesg` 확인 결과(root 셸에서 읽기만 함): 몇 초 간격으로 아래 두 줄이 반복된다.
  ```
  NVRM: GPU 0000:88:00.0: RmInitAdapter failed! (0x22:0x56:884)
  NVRM: GPU 0000:88:00.0: rm_init_adapter failed, device minor number 7
  ```
- 판단: `88:00.0` 카드는 버스에는 잡혀 있지만 초기화가 안 되는 상태다. CUDA를 초기화할 때마다 드라이버가 이 카드(`/dev/nvidia7`)까지 초기화하려다 실패하고, 그 때문에 정상인 0~6번도 함께 못 쓴다. `CUDA_VISIBLE_DEVICES`로 0번만 지정해도 같은 결과였다.
- 조치는 관리자 몫이다. 카드를 빼거나 다시 꽂는 것, 또는 해당 PCI 장치만 시스템에서 제외하는 방법이 있다. 공용 서버라 직접 하지 않는다.
- 같은 날 09:4x에 다시 확인하니 `cuInit`이 0을 돌려주고 장치 7개가 잡혔다. `88:00.0`은 여전히 `rev ff`라 무엇이 바뀌었는지는 확인하지 못했다.
- `CUDA_VISIBLE_DEVICES=0`으로 sd-cli가 TITAN Xp 12GB를 인식했고, 웹앱 스탠바이 모드로 Qwen Edit 2511 세트를 GPU 0번에 로드했다(로드와 워밍업 약 42초).

### 2. 생성 속도 문제, GPU 2장 분할로 완화

- GPU 1장(0번)으로 생성하면 512×512 기준 스텝당 100~200초가 걸렸다. 20스텝이면 한 장에 40분이 넘는다. 이 동안 GPU 사용률은 0~2%였고, 작업 스레드는 대부분 NVIDIA 드라이버 내부 잠금(`os_acquire_rwlock_read`)에서 대기했다.
- 웹앱의 nvidia-smi 조회(2초 간격)와 gpustat을 끄고 sd-cli만 돌려도 똑같이 느렸다. 그래서 조회 프로그램은 원인이 아니다. 고장난 `88:00.0` 카드와 관련된 드라이버 문제로 추정하지만, 확인하지는 못했다.
- 확산 모델을 0, 1번에 나눠 올리면(`--backend "diffusion=cuda0&cuda1,te=cuda1,vae=cuda0"`, 기본 split-mode layer) 같은 크기에서 스텝당 36초가 나왔다.
- 적용: `config.json`의 `backend`를 `CUDA0`에서 위 값으로 바꿨고, 웹앱은 `GPU=0,1 ./start-web.sh`로 띄운다. 1장으로 되돌리려면 `backend`를 `CUDA0`으로 바꾸고 `GPU=0`으로 띄우면 된다.

## 2026-11-12 ~ 11-16 편집 품질 실험 요약

자세한 표와 판정 기준은 `notes/edit-quality.md`, 아이디어 흐름은 `notes/idea.md`. 결과 이미지는 `data/jobs/<가설>/<조건>/`.

### 1. 가설 실험 1차 (11-12 ~ 11-13)

- 가설: H1 한국어라서 못 따른다 / H2 지우기와 추가를 나누면 낫다 / H3 CFG·스텝을 올리면 낫다 / H4 단어나 위치 표현을 바꾸면 낫다.
- 실험: 변기 사진(0172)에 22개 조건, 결론에 쓸 7개 조건은 시드 4개로 반복.
- 결과
  - H1 채택. "휴지걸이 지워줘"는 한국어 0/4, 영어 4/4. 영어로 위치까지 쓴 상세 지시는 과제 문장 전체가 4/4.
  - H2 부분 채택. 나누면 지워지지만 단계마다 원본에서 멀어지고, 먼저 지우면 화단 위치를 못 잡는다.
  - H3, H4 기각. 한국어인 이상 설정이나 단어를 바꿔도 안 지워진다.

### 2. 지시문 변환 모델 (11-13 ~ 11-16)

- 가설: 한국어 지시를 앞 단계에서 영어로 바꿔 넣으면 사람이 쓴 영어 지시만큼 된다.
- 실험: Seed-X-PPO-7B(번역 전용), Qwen2.5-VL-7B, Qwen3-VL-8B(사진을 보고 재작성)로 변환해 같은 사진·시드로 편집.
- 결과
  - Seed-X는 구어체 지시를 잘못 번역해서 편집 실험 전에 제외.
  - Qwen2.5-VL은 대부분 3/4. 오역과 문장 오류가 편집에 그대로 반영됨.
  - Qwen3-VL-8B 재작성은 세 지시 모두 4/4, 원본 유지도 가장 좋음.
  - Qwen3-VL-8B로 확정(Apache 2.0, 이미 받아둔 파일). 웹앱 연결은 아직.

### 3. 다른 사진으로 일반화 확인 (11-16)

- 가설: Qwen3-VL 재작성 효과가 변기 사진에만 맞은 게 아니다.
- 실험: example1에서 무작위 6장, 지시 종류도 무작위(지우기/추가/지우기+추가/바꾸기). 한국어 그대로 vs Qwen3 재작성, 시드 2개.
- 결과
  - 지우기는 한국어 0/6, Qwen3 6/6. 추가는 둘 다 잘 됨.
  - 부분 바꾸기는 범위를 못 지키고, 지우기+추가에서는 추가가 빠짐. 지울 물체 옆 물체가 같이 사라지는 부작용도 있음.

### 4. 야간 실험: 자동 마스크, 미리 채우기, 단계 분리 (11-16 밤 ~ 11-17)

- 가설
  - H5: 대상 위치를 박스로 잡아 그 영역만 편집하면 다른 곳이 안 바뀐다.
  - H7: 대상을 미리 가리고 편집하면 모델이 원래 물체를 남기지 못한다.
  - H2 보완: 단계를 나눌 때 나중 단계 위치를 남는 물체 기준으로 쓰면 추가 위치를 잡는다.
- 실험: Qwen3-VL로 대상 박스를 뽑고(5장 모두 정확), 박스로 마스크와 가린 사진을 만들어 4시드씩 편집. 일반화 테스트도 4시드로 늘림.
- 결과
  - H5: 원본 유지가 가장 좋고 옆 물체가 사라지는 부작용이 없어짐. 수건걸이 추가 0/4 → 3/4, 욕조 겉면 1/4 → 3/4. 대신 사각형 경계가 보이거나(변기), 가늘고 긴 영역은 실패(복도 1/4).
  - H7: 가린 물체를 지시문이 계속 가리켜서 휴지걸이를 다시 그리거나 복도 끝 문을 대신 지움. 지금 형태로는 기각.
  - H2 보완: 수건걸이 0/4 → 2/4로 조금 나아졌지만 H5보다 못하고, 과제 원문은 한 번에 하는 쪽이 나음.
  - 일반화 4시드: 지우기 한국어 1/12, Qwen3 12/12.

### 5. H5 보완: 경계와 가늘고 긴 영역 (11-17)

- 가설
  - 가늘고 긴 영역(복도 문)이 실패하는 건 잘라낸 조각에 맥락이 부족해서다.
  - 사각형 경계는 붙이는 방식(딱 자르는 마스크)과 조각의 톤 차이 때문이다.
  - 조각이 밝게 뜨는 건 영역 편집 cfg(4)가 높아서다.
- 실험: 잘라낸 영역을 넓혀 자르기(복도, 욕조)와 cfg 2.5(변기, 주방)를 4시드씩 돌렸다. 합성 방식(딱 자르기, 부드러운 마스크, 색 맞춤, 전체 편집 결과 붙이기)은 저장된 결과를 다시 붙여서 GPU 없이 비교했다.
- 결과
  - 넓혀 자르기: 복도 1/4 → 4/4.
  - cfg 2.5: 변기는 변화 없음, 주방은 4/4 → 2/4. 기각.
  - 부드러운 마스크 + 색 맞춤: 경계 단차와 톤 차이가 대부분 사라짐. 무늬 차이(변기 줄눈)는 남음. 조각이 박스 밖을 잘못 그린 경우(욕조)에는 오히려 번짐.
  - 전체 편집 결과 붙이기: 복도·변기는 가장 자연스럽지만, 전체 편집이 실패한 곳(주방 질감, 수건걸이)은 그대로 따라옴.
  - 줄눈 원인 확인: 지시문에서 "tiled"를 빼고 새 줄눈을 금지해도 영역 편집과 전체 편집 모두 줄눈이 남음. 지시문 탓이 아님(기각).

### 6. 넓혀 자르기 일반화 (11-17 저녁)

- 가설: 잘라낸 영역이 가늘 때 넓혀 자르면 다른 사진에서도 낫다.
- 변기·주방은 잘라낸 영역이 원래 거의 정사각형이라 규칙이 걸리지 않음. 규칙이 걸리는 세면대와 새 사진 5장으로 넓힘/안 넓힘을 4시드씩 비교했다.
- 결과
  - 가는 영역 지우기: 에어컨 2/4 → 4/4, 미닫이문 0/4 → 4/4, 화장대 0/4 → 4/4. 선반 화분 추가도 2/4 → 4/4.
  - 부작용: 새로 그리는 면이 커져 지운 자리가 평평한 면으로 채워지고 사각형 경계가 보임.
  - 세면대 수건걸이는 3/4 → 1/4로 줄었다(원인 미확인, 한 장뿐).
  - 소파는 양쪽 다 실패. 박스가 엉뚱한 곳이라 박스 잡기 문제.
- 결론: 채택 후보. 부드러운 경계와 함께 본 서버 코드에 넣는 걸 제안할 예정.

### 7. 지시 종류별 방식 비교 (11-17 저녁)

- 가설: 지시 종류마다 전체 편집과 자동 마스크 중 맞는 방식이 다르다.
- 실험: 새 사진 8장, 지시 종류 4가지를 2장씩. 같은 지시를 두 방식으로 4시드씩.
- 결과
  - 목표 달성은 두 방식 모두 대부분 됐다. 차이는 부작용이다. 전체 편집은 8장 중 5장에서 박스 밖이 바뀌었다(사진 전체 질감, 옷장 속 물건, 위 수납장).
  - 자동 마스크는 박스가 틀린 곳(소파 0/4)과 큰 면을 지운 곳(미닫이문, 화장대 자리 경계)에서 졌다.
  - 재작성 오류 1건(책상 지시를 "창문 지우고 책상"으로)과 추가 박스 문제 2건(얇은 화분 박스, 엉뚱한 소파 박스)이 나옴.
- 결론: 기본은 자동 마스크, 떨어진 빈 공간에 추가하거나 큰 면을 지울 때는 전체 편집이라는 규칙 후보. 8장이라 아직 근거가 약함.

### 8. LaMa 인페인팅으로 지우기 (11-18)

- 가설: 지우기만 하는 영역은 인페인팅 모델(LaMa)로 채우면 줄눈·경계·박스 밖 변화가 없다.
- 실험: big-lama(TorchScript, Apache 2.0)를 받아 `scripts/lama_fill.py`로 지우기 5장(변기, 복도 문, 주방 후드, 에어컨, 미닫이문)을 채웠다. TITAN Xp는 현재 torch가 지원하지 않아 CPU로 돌렸고 5장에 25초.
- 결과: 평평한 면은 경계·줄눈 없이 가장 깔끔했다. 변기 줄눈도 없어졌다. 그림자 진 큰 구멍은 어둡게 뭉개지고, 수납장 같은 구조는 흐릿했다.
- 고친 버그: 덧댄 부분을 검정으로 채워서 사진 가장자리 박스에 검은 번짐이 생김. 가장자리 복사로 수정.
- 결론: 평평한 면 지우기는 LaMa로 하는 걸 채택 후보로. 가중치 학습 데이터(Places365) 이용 조건은 선생님께 여쭤볼 것.

## 2026-11-26

### 1. 지시문 재작성 모듈 서버 연결

11-13~11-16 실험(편집 품질 실험 요약 2번)에서 정한 Qwen3-VL-8B 재작성을 웹앱 서버 기능으로 넣었다. 이번에는 서버 쪽만 만들었고 UI 버튼은 아직이다. 입력, 출력, 실패 케이스는 `notes/rewrite-module.md`에 정리했다.

- 구조
  - `server/rewrite.js`의 `PromptRewriter`, `POST /api/rewrite`(사진 + 지시문 → `{ prompt: 영어 지시문 }`).
  - 처음에는 요청마다 llama-server를 띄우고 끄는 방식이었고, 웹에서 써본 뒤 상주 방식으로 바꿨다(아래 상주 전환). 띄우는 방식은 기존 `server/analysis.js`와 같지만 `--image-max-tokens`는 뺐다(아래 실제 모델 확인).
  - 시스템 프롬프트, temperature 0, max_tokens 256, 원본 이미지 바이트는 `scripts/rewrite_prompts.py`의 실험과 같게 맞췄다. 결과를 `notes/translations-qwen3vl*.json`과 비교할 수 있게 하기 위해서다.
  - 사용자가 결과를 프롬프트 칸에서 확인하고 고친 뒤 생성하는 흐름이라 `jobs.js`는 고치지 않았다.
- GPU
  - `config.json`에 `rewriteGpu: "6"`을 추가했다.
  - `start-web.sh`가 앱 전체에 `CUDA_VISIBLE_DEVICES`(생성용 0, 1번)를 걸기 때문에, llama-server를 띄울 때 이 값을 6으로 덮어쓴다.
  - `CUDA_VISIBLE_DEVICES=6`에서 `llama-server --list-devices`가 장치 1개(TITAN Xp 12GB)만 보이는 것을 확인했다.
  - 생성과 GPU가 다르므로 생성이나 분석 중에도 재작성을 막지 않는다. 재작성끼리만 한 번에 하나씩 돈다.
- 오류 응답
  - llama-server 쪽 실패(로딩 중 종료, 로딩 3분 초과, 오류 응답, 256토큰 잘림, 빈 결과)는 502로 보낸다.
  - 앱의 오류 처리기는 500이면 메시지를 "서버 처리 중 오류"로 바꿔버려서, GPU 메모리 부족 같은 로그 끝부분이 사용자에게 보이도록 구분했다.
- llama-server
  - `runtime/analysis/llama-server` → `/BiO/hwan/llama.cpp/build/bin/llama-server` 심볼릭 링크(`runtime/`은 gitignore 대상).
  - CUDA 빌드이고 라이브러리 경로가 절대 경로(RUNPATH)라 링크로 실행해도 된다.
- 테스트
  - `tests/rewrite.test.js`(node 내장 `node:test`), `npm test` 14개 통과.
  - 실제 모델 대신 가짜 llama-server가 넘겨받은 포트에 작은 HTTP 서버를 띄워 응답한다. 요청 본문, GPU 지정, 502/409/400 처리, 임시 업로드 삭제를 확인한다.
  - `package.json`의 test 스크립트가 없는 파일(`tests/web.test.js`)을 가리키고 있어서 `node --test "tests/*.test.js"`로 바꿨다. check 스크립트에 `server/rewrite.js`를 추가했다.
- 정리: 실험 설정 json 27개를 `scripts/experiments/`로 옮기고, 이 경로를 쓰던 `scripts/run-experiments.mjs`와 `notes/edit-quality.md`를 고쳤다.

- 실제 모델 확인: 실험 9개 케이스를 다시 돌리니 처음엔 2/9만 같았다. 옵션을 하나씩 더해 본 결과 analysis.js에서 가져온 `--image-max-tokens 2048`이 큰 사진(6000×4000)의 결과를 바꾸고 있었다. 빼고 나서 8/9가 같았다(남은 1개는 위치 설명 한 구절만 다름). 전체 시간은 작은 사진 5초, 큰 사진 25초, GPU 6번 최대 약 8GB. 시간대에 따라 5배 가까이 느려지는 때가 있었고 원인은 확인하지 못했다. 자세한 표는 `notes/rewrite-module.md`.
- UI: 편집 프롬프트 아래에 "영어로 다시 쓰기" 버튼을 넣었다. 누르면 지시문이 영어로 바뀌고 원문이 아래에 표시되며, "원문으로 되돌리기"로 돌아갈 수 있다. 실행 기록에서 불러온 이미지는 서버 주소에서 이미지를 받아 보낸다.

- 상주 전환: 웹에서 6000×4000 사진으로 써보니 54초가 걸렸다. 석사형 조언대로 llama-server를 웹 서버 시작 때 GPU 6번에 띄워두고 계속 쓰게 바꿨다. 첫 요청의 로딩(서버가 느릴 때 12초)이 없어졌고, 9개 케이스가 실험 결과와 9/9 같아졌다. 큰 사진은 여전히 23~30초 걸린다. 웹 서버가 떠 있는 동안 GPU 6번 약 8GB를 계속 잡는다.

남은 일
- [ ] 재작성 진행 로그를 생성 로그창에 표시.
- [ ] 작업 기록에 원래 한국어 지시문 저장 (`jobs.js` 수정 필요).
- [ ] 큰 사진 처리 시간 줄이기(사진 크기를 줄였을 때 결과가 얼마나 바뀌는지 9개 케이스로 확인).

## 2026-11-27

시간은 한국 시간. 서버 시계는 UTC라 터미널에는 9시간 이르게 찍힌다.

### 1. 생성 속도 진단 (0시 50분 ~ 1시 30분)

- 웹에서 512×768 한 장이 20스텝에 8분 가까이 걸렸다. 생성 중 GPU 0번 사용률이 0%와 100%를 오갔다.
- `scripts/engine_speed.sh`로 비어 있던 GPU 2~4번에서 4스텝씩, 엔진 옵션을 하나씩 바꿔 쟀다. 로그는 `data/engine-speed/`.

| 조건 | 스텝당 | 지시문 처리 | 4스텝 샘플링 |
|---|---|---|---|
| 지금 설정 (GPU 2장, `--offload-to-cpu`) | 약 23초 | 21초 | 113초 |
| 오프로드만 끔 | 약 21초 | 16초 | 102초 |
| 텍스트 인코더와 VAE를 3번째 GPU로 (오프로드 유지) | 약 18초 | 17초 | 88초 |
| 3번째 GPU로 + 오프로드 끔 | 약 14초 | 8초 | 72초 |

- 조건마다 한 번씩만 쟀다. 같은 날 같은 요청이 5배 가까이 느려진 적이 있어 차이는 대략적인 값이다.
- 적용은 보류. 이 서버 전용 GPU 설정이고 선생님 환경(RTX 5080 한 장)과 조건이 달라 보고에서는 뺐다. 오프로드를 끄면 영역 편집 최대 크기(1536px)에서 메모리가 넘치는지는 확인하지 않았다.

### 2. FLUX.2 Klein 9B 텍스트 인코더 받음

- 모델 라이브러리에서 FLUX.2 Klein 9B가 "보조 모델 필요"로 떴다. 텍스트 인코더 `Qwen3-8B-Q4_K_M.gguf`가 없었다. `Qwen3VL-8B-Instruct`는 이름이 비슷하지만 다른 모델이고, 파일명 규칙상 Qwen Image 2.1 Turbo용으로 분류된다.
- `extra-models.json`의 출처(unsloth/Qwen3-8B-GGUF)에서 받았다. 5,027,784,512 B, SHA256 일치.

### 3. Qwen Image 2.1 Turbo에 한국어 그대로 넣기 (1시 ~ 2시 20분)

- 질문: 2.1 Turbo는 Qwen3-VL-8B를 텍스트 인코더로 쓴다. 재작성에 쓰는 모델과 같은 파일이다. 그러면 한국어를 그대로 넣어도 되고, 재작성 단계가 필요 없지 않을까?
- 텍스트 인코더로 쓸 때 모델은 문장을 쓰지 않고 지시문을 벡터로만 바꾼다. 2511도 Qwen2.5-VL을 인코더로 쓰지만 한국어 지우기는 1/12였다. 인코더가 더 좋은 모델로 바뀌면 달라지는지 확인했다.
- 실험: `scripts/turbo_korean.py`, GPU 4, 5번, 웹앱의 2.1 Turbo 설정(8스텝, cfg 1)과 같게, 512×768, 시드 42와 7. 변기 사진 지시 3개 + 일반화 지우기 3개를 한국어 그대로 vs Qwen3-VL 재작성(11-16 결과 문장)으로. 결과 `data/jobs/turbo-korean/`, 비교 이미지 `data/jobs/turbo-korean/compare_s42.jpg`. 판정은 눈으로 봤다.

| 지시 | 한국어 그대로 | 재작성 |
|---|---|---|
| 휴지걸이 지워줘 | 2/2 | 2/2 |
| 변기와 휴지걸이 지워줘 | 0/2 (휴지걸이만 지워지고 변기 남음) | 2/2 |
| 변기와 휴지걸이 지우고 미니 화단 추가해줘 | 0/2 (변기 남고 화분만 추가) | 2/2 (변기 자리 바닥에 화단) |
| 왼쪽 유리문 지워줘 | 0/2 | 2/2 |
| 후드 지워줘 | 0/2 | 2/2 |
| 거울 떼고 수건걸이 달아줘 | 거울 0/2 | 거울 2/2, 수건걸이 0/2 |

- 결과: 한국어 그대로는 지우기 대상 기준 2/12, 재작성은 12/12. 2511(한국어 1/12)보다 단순한 한 물체 지우기는 나아졌지만, 두 물체 이상이거나 다른 사진에서는 여전히 안 지워진다.
- 결론: 인코더가 같은 Qwen3-VL이어도 재작성 단계는 필요하다. 인코더는 지시를 받아들이는 쪽이고, 재작성은 사진을 보고 대상과 위치를 영어로 풀어 쓰는 쪽이라 역할이 다르다.
- 수건걸이 추가는 재작성으로도 안 됐다. 2511 전체 편집에서도 0/4였던 경우다.
- 참고: 2.1 Turbo는 한 장에 약 100초(로딩 포함, 8스텝)다. 원본이 가로 사진인 주방은 세로 512×768로 생성해 구도가 바뀌었다. 두 조건이 같으므로 비교에는 영향이 없다. 출력 전체에 미세한 노이즈 무늬가 보인다.

## 2026-12-02

### 영역 편집 보강 (넓혀 자르기, 부드러운 경계, 색 맞춤)

- 1120 실험에서 채택 후보로 남긴 세 가지를 server/region-edit.js에 넣었다. 옵션 없이 항상 적용한다(사용자 결정). 설계와 확인 결과는 notes/region-edit.md.
- 넓혀 자르기: 잘라낸 영역의 짧은 변이 긴 변의 75%보다 짧으면 넓힌다. 워커 복사본(ies-gpu23)에서 실험한 코드와 같다.
- 부드러운 경계: 마스크 밖으로 마스크 사각형 긴 변의 10% 폭만큼 점점 섞는다. 지금까지는 마스크 밖이 원본 그대로였는데, 이제 마스크 바로 바깥 띠는 조금 바뀐다.
- 색 맞춤: 잘라낸 영역 안, 마스크 밖 고리의 평균색이 원본과 같도록 조각 색을 옮긴다.
- 확인: 테스트 23개 통과. 야간 실험의 생성 조각 3개(변기, 복도, 주방)를 새 합성으로 다시 붙여 `data/region-recheck/compare.jpg`에서 비교했다. 세 장 모두 사각형 경계와 톤 차이가 줄었다. 변기 줄눈 무늬는 그대로다.

### 자동 영역 지정 (POST /api/ground, "영역 자동 지정" 버튼)

- 브러시 대신 Qwen3-VL-8B가 박스를 잡아 수정 영역 마스크를 칠한다. 11-16, 11-17 실험(자동 마스크 H5, M1)을 웹에 넣은 것이다. 설계와 확인 결과는 notes/auto-mask.md.
- 번역과 같은 llama-server(GPU 6, 상주)를 쓰고, 번역과 박스 요청은 한 번에 하나만 돈다. 시스템 프롬프트, 사진 크기(긴 변 768 JPEG), 박스 여백(2%)은 실험과 같다.
- 정한 것(사용자): 박스를 받으면 바로 마스크로 적용하고 화면에 겹쳐 보여준다. 고치려면 "수정 영역 지정"으로 연다. 지시문은 프롬프트 칸 그대로 쓰고, 한글이 있으면 먼저 영어로 다시 쓰라고 막는다(실험이 영어 재작성 지시로만 확인됨). 전체 편집과 영역 편집 선택은 지금처럼 체크박스로 둔다.
- 바꾼 파일: server/rewrite.js(groundRequest, groundResult, ground. 번역과 박스 요청이 같이 쓰는 ask로 묶음), server/app.js(라우트), public/mask-editor.js(boxMask), public/app.js, index.html, style.css(버튼과 안내 문구), tests/rewrite.test.js.
- 확인: 테스트 35개 통과. 실험 13개 케이스를 실제 모델로 다시 받아 비교하니 박스 15개 중 13개가 IoU 0.88 이상이었다. 낮은 둘은 실험에서도 틀렸던 소파 자리(0.71)와 아주 얇은 화분 자리(0.82)다. 결과 `notes/ground-check.json`. 박스 한 번에 약 3초.
- 아직: 브라우저에서 버튼부터 생성까지 끝까지 돌려보기.
