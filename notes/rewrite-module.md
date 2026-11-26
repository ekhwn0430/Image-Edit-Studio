# 지시문 재작성 모듈 (server/rewrite.js)

한국어(또는 다른 언어) 편집 지시문과 사진을 받아, 편집 모델에 넣을 영어 지시문 한 문단으로 바꾼다. 사용자는 결과를 프롬프트 칸에서 확인하고 고친 뒤 평소처럼 생성한다. 생성 쪽 코드(jobs.js)는 건드리지 않는다.

## 입력

- POST /api/rewrite, multipart/form-data
  - image: 편집할 사진 1장 (PNG, JPEG, WebP, BMP, 20MB 이하)
  - prompt: 편집 지시문 (앞뒤 공백 제거 후 1~8,000자)

## 출력

- 200, `{ "prompt": "<영어 지시문 한 문단>" }`
- 결과가 나올 때까지 요청 하나로 기다린다. 진행 로그를 웹 로그창에 보여주는 건 UI 단계에서 붙인다.

## 동작

1. 빈 포트를 하나 받고 llama-server(runtime/analysis/llama-server)를 띄운다.
   - 모델: Qwen3VL-8B-Instruct-Q4_K_M + mmproj-Qwen3VL-8B-Instruct-F16. 모델 목록에서 family qwen21-turbo의 text_encoder / vision_encoder로 찾는다 (analysis.js와 같은 방식).
   - GPU: config.json의 rewriteGpu (현재 6). start-web.sh가 앱 전체를 생성용 GPU로 묶어두기 때문에, 재작성 서버는 CUDA_VISIBLE_DEVICES를 따로 덮어쓴다.
2. /health가 응답할 때까지 0.25초 간격으로 기다린다 (최대 3분).
3. /v1/chat/completions에 시스템 프롬프트, 사진, 지시문을 보낸다.
   - 시스템 프롬프트, temperature 0, max_tokens 256, 원본 이미지 바이트는 scripts/rewrite_prompts.py의 REWRITE_RULES_SYSTEM 실험과 같다. 결과를 notes/translations-qwen3vl*.json과 비교할 수 있게 하기 위해서다.
4. 성공하든 실패하든 llama-server를 끄고 종료를 기다린다. 요청마다 띄우고 끄므로 GPU 메모리를 계속 잡고 있지 않는다.

생성과 GPU가 다르므로 이미지 생성이나 분석이 도는 중에도 재작성을 할 수 있다. 재작성끼리는 한 번에 하나만 돈다.

## 실패 케이스

| 상황 | 응답 | 메시지에 담는 것 |
|---|---|---|
| llama-server 링크 없음 | 400 | runtime/analysis/llama-server 확인 |
| Qwen3-VL-8B 모델 파일 없음 | 400 | models/ 확인 |
| 이미지 없음, 지원하지 않는 형식 | 400 | 지원 형식 |
| 지시문이 비었거나 8,000자 초과 | 400 | 허용 길이 |
| 이미지 20MB 초과 | 413 | 크기 제한 |
| 재작성이 이미 진행 중 | 409 | 진행 중 |
| 로딩 중 llama-server 종료 (GPU 메모리 부족 등) | 502 | 종료 코드와 로그 끝부분 |
| 로딩 3분 초과 | 502 | nvidia-smi 확인 |
| llama-server가 오류 응답 | 502 | llama-server 오류 메시지 |
| 결과가 256토큰에서 잘림 | 502 | 지시문을 나눠 다시 시도 |
| 결과가 비어 있음 | 502 | 모델 파일, 로그 확인 |

llama-server 쪽 실패를 502로 둔 이유: 앱의 오류 처리기는 500이면 메시지를 "서버 처리 중 오류"로 바꿔버린다. 로그 끝부분이 사용자에게 보여야 원인을 알 수 있어서 502(뒤쪽 서버 실패)로 구분했다.

잡지 못하는 것: 출력이 영어가 아니거나, 지시문 외의 말이 섞이거나, 요청하지 않은 물체를 추가하는 경우. 자동으로 판별하기 어려워서 사용자가 프롬프트 칸에서 확인하고 고치는 단계로 막는다.

## 테스트

tests/rewrite.test.js, `npm test` (node 내장 node:test). 실제 모델 대신 가짜 spawn이 넘겨받은 --port에 작은 HTTP 서버를 띄워 /health와 /v1/chat/completions에 응답한다.

## 나중에 할 것

- UI: "영어로 다시 쓰기" 버튼, 재작성 진행 로그를 생성 로그창에 표시 (SSE rewrite 이벤트)
- 작업 기록에 원래 한국어 지시문 저장 (jobs.js 수정 필요)
- 재작성 서버를 상주시켜 로딩 시간 줄이기 (로딩 시간을 재본 뒤 판단)
