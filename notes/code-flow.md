# 코드 구조와 편집 요청 흐름

2026-11-10 기준. 편집 품질 과제(`notes/edit-quality.md`)를 진행하기 위해 정리했다.

## 파일별 역할

| 파일 | 역할 |
|---|---|
| `server/index.js` | 시작점. 127.0.0.1:3210으로 서버를 띄운다 |
| `server/app.js` | API 주소 정의. 업로드 받기(multer), 진행 상황 실시간 전송(SSE), 로컬 접속만 허용 |
| `server/models.js` | `config.json`과 `models/`를 뒤져서 메인 모델, VAE, 텍스트·비전 인코더 조합을 고른다 |
| `server/jobs.js` | 작업 하나의 전체 수명. 검증, 파일 저장, 엔진 실행, 진행률, 히스토리 |
| `server/engine.js` | 스탠바이 모드. 모델을 메모리에 올려둔 `sd-server`에 HTTP로 요청한다 |
| `server/region-edit.js` | 마스크 모드. 칠한 영역 주변만 잘라 생성하고 원본에 합성한다 |
| `server/analysis.js` | 이미지 분석 메뉴(별도 기능, llama-server 사용) |
| `server/resources.js` | CPU, RAM, GPU 사용량 수집 |
| `server/storage.js` | JSON 읽기/쓰기, 오류 객체 생성 |
| `public/app.js` | 웹 UI. 입력값을 모아 `/api/jobs`로 보낸다 |
| `public/mask-editor.js` | 브러시로 수정 영역을 칠해 투명 배경 PNG 마스크를 만든다 |
| `public/model-profiles.js` | 모델별 CFG·스텝 기본값. 서버와 UI가 같이 쓴다 |
| `public/size-options.js` | 직접 지정 / 원본 크기 / 원본 비율 유지에 따른 너비·높이 계산 |

## 입력부터 출력까지

```
[브라우저 public/app.js]
  사진 + 지시문 + 크기/스텝/시드 (+ 마스크 PNG)
        │ FormData POST /api/jobs
        ▼
[app.js] 로컬 접속 확인 → 업로드를 data/uploads에 임시 저장
        ▼
[jobs.js create()]
  1) generationOptions(): 지시문 길이, 크기(16의 배수), 스텝, 시드, cfg 검증
  2) library.resolve(): 사용할 모델 4종 + 엔진 경로 + GPU 이름 결정
  3) data/jobs/<작업ID>/ 만들고 input.jpg 복사
  4) 마스크 모드면 prepareRegion(): 칠한 영역 + 여백 15%만 잘라 edit-input.png
  5) history.json에 기록 → run()
        ▼
[실행] 모드에 따라 둘 중 하나
  일반: sd-cli를 작업마다 새로 실행 (buildArguments)
  스탠바이: 떠 있는 sd-server에 /sdcpp/v1/img_gen 요청 (engine.js generate)
        │ 진행 로그 "3/20 - 1.2s/it" → 진행률 → SSE로 브라우저에 전송
        ▼
[결과]
  일반: output.png
  마스크: generated.png → compositeRegion() → 원본 해상도 output.png
        ▼
[브라우저] /media/<작업ID>/output.png 표시
```

## 과제와 직접 관련된 점

1. 사진은 고칠 원본이 아니라 참고 이미지로 들어간다.
   - `buildArguments()`는 사진을 `-r`(reference)로 넘긴다.
   - 모델은 사진을 보면서 노이즈에서 지정한 크기의 그림을 처음부터 새로 그린다. 그래서 마스크가 없으면 화면 전체가 다시 그려지고, 결과 크기도 원본이 아니라 지정한 크기가 된다.
   - 원본 위에 덧칠하는 게 아니라, 원본을 옆에 놓고 따라 그리면서 지시대로 바꾸는 방식이다.
2. 지시문은 거의 그대로 모델에 들어간다.
   - `editPrompt()`(`server/jobs.js`)는 마스크 모드일 때만 영어 문장을 하나 덧붙이고, 나머지는 사용자가 쓴 한국어를 그대로 넘긴다.
   - 지시문을 읽는 건 Qwen2.5-VL(텍스트 인코더)이다. 지시를 이해하는 품질은 여기서 정해진다.
3. 모델 안쪽은 세 단계다.
   - Qwen2.5-VL이 지시문과 사진을 읽어 조건을 만든다.
   - Qwen-Image-Edit 본체가 그 조건으로 노이즈를 스텝 수만큼(기본 20) 걷어낸다. CFG는 조건을 얼마나 세게 따를지 정하는 값이다(기본 2.5, 마스크 모드 4).
   - VAE가 결과를 픽셀 이미지로 바꾼다.
4. 마스크 모드에서는 칠한 영역 바깥 픽셀이 원본 그대로 유지된다. 합성할 때 안쪽 방향으로만 경계를 부드럽게 한다.

## 개선할 수 있는 지점

| 손댈 곳 | 할 수 있는 것 | 관련 가설 |
|---|---|---|
| `editPrompt()` | 지시문을 영어로, 구체적으로 바꾸기 | H1 |
| `create()` / `run()` | 제거와 추가를 두 번에 나눠 실행 | H2 |
| `region-edit.js` | 마스크로 영역 강제 | H3 |
| `model-profiles.js` | CFG, 스텝 | H4 |
