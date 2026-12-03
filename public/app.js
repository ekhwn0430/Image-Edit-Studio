import { imageSize } from './size-options.js';
import { MaskEditor, boxMask } from './mask-editor.js';
import { setupSidebar } from './sidebar.js';
import { setupTheme } from './theme.js';
import { MODEL_PROFILES } from './model-profiles.js';
import { setupAnalysis } from './analysis.js';
import { setupAnalysisHistory } from './analysis-history.js';

const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const paths = {
  search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
  folder: '<path d="M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>',
  sidebar: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18m7-13-4 4 4 4"/>',
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  sliders: '<path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2"/><circle cx="16" cy="17" r="2"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7m2-4v5l3 2"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M3 16v4a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-4"/>',
  download: '<path d="M12 3v13m-5-5 5 5 5-5M3 16v4a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sparkles: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Zm7-2v4m-2-2h4"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  shuffle: '<path d="m16 3 4 4-4 4m4-4h-4L8 17H3m0-10h5l3 4m2 3 3 3h4m-4-4 4 4-4 4"/>',
  terminal: '<path d="m4 6 5 6-5 6m8 0h8"/>',
  cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M8 2v3m8-3v3M8 19v3m8-3v3M2 8h3m-3 8h3m14-8h3m-3 8h3"/>',
  gpu: '<rect x="3" y="5" width="18" height="13" rx="2"/><circle cx="12" cy="11.5" r="4"/><path d="M7 21v-3m10 3v-3M1 8h2m-2 6h2"/>',
  memory: '<rect x="2" y="5" width="20" height="13" rx="2"/><path d="M6 9v5m4-5v5m4-5v5m4-5v5M6 18v3m4-3v3m4-3v3m4-3v3"/>',
  refresh: '<path d="M20 8a8 8 0 0 0-14-3L3 8m0-6v6h6M4 16a8 8 0 0 0 14 3l3-3m0 6v-6h-6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.01"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  edit: '<path d="m15 4 5 5M4 20l1-6L16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L10 19l-6 1Z"/>',
  trash: '<path d="M3 6h18m-16 0 1 14h12l1-14M9 6V3h6v3m-5 4v6m4-6v6"/>'
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.image}</svg>`;
for (const element of all('[data-icon]')) element.innerHTML = icon(element.dataset.icon);
setupSidebar();
setupTheme();

const state = { models: [], history: [], resources: {}, activeJobId: null, displayJobId: null, main: null, references: [], sourceJobId: null, filter: 'all', openMenu: null, connected: false, creating: false, modelOverrides: {}, view: 'result', originalPrompt: null };
const selectedProfile = () => state.models.find(model => model.id === $('#main-model').value)?.profile || MODEL_PROFILES['qwen-edit-2511'];
let dialogAction;
const maskEditor = new MaskEditor(mask => { clearMask(); state.mask = mask; renderImages(); });
const analysisUI = setupAnalysis({ api, getMain: () => state.main, onBusy: busy => { if (state.analysisBusy !== busy) { state.analysisBusy = busy; renderModels(); } } });
const analysisHistoryUI = setupAnalysisHistory({ api });

function clearMask() { if (state.mask?.blob) URL.revokeObjectURL(state.mask.url); state.mask = null; }

function renderMaskControls() {
  const preserve = $('#preserve-original').checked;
  const profile = selectedProfile();
  $('.options-note').innerHTML = `EULER <i>·</i> CFG ${preserve ? profile.regionCfg : profile.cfg} <i>·</i> CPU OFFLOAD${profile.fixedSteps ? ' · TURBO 8 STEPS' : ''}`;
  $('#edit-mask').disabled = !state.main || !preserve;
  $('#ground-mask').disabled = !state.main || !preserve || state.grounding;
  $('#remove-mask').hidden = !state.mask;
  $('#mask-summary').textContent = !preserve ? '전체 이미지 편집 모드입니다.' : !state.main ? '메인 이미지를 선택한 뒤 수정할 영역을 칠해주세요.' : state.mask ? `수정 영역 선택됨 · 선택 밖 원본 보존${state.main.width ? ` · 최종 ${state.main.width} × ${state.main.height}px` : ''}` : '지울 물체와 새 물체를 배치할 영역을 지정해주세요.';
}

async function api(url, options = {}) {
  if (options.body && !(options.body instanceof FormData)) {
    options.headers = { ...options.headers, 'Content-Type': 'application/json' };
    options.body = JSON.stringify(options.body);
  }
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `요청 실패 (${response.status})`);
  return body;
}

function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { $('#toast').hidden = true; }, 4500);
}

function showPage(page) {
  if (!['editor', 'analysis', 'analysis-history', 'models', 'history'].includes(page)) page = 'editor';
  for (const element of all('.page')) { element.hidden = element.id !== `page-${page}`; element.classList.toggle('active', !element.hidden); }
  for (const element of all('.nav-item')) element.classList.toggle('active', element.dataset.page === page);
  $('#breadcrumb-page').textContent = { editor: '이미지 편집', analysis: '이미지 분석', 'analysis-history': '분석 히스토리', models: '모델 라이브러리', history: '실행 히스토리' }[page];
  if (location.hash !== `#${page}`) history.replaceState(null, '', `#${page}`);
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function bytes(value) {
  if (!Number.isFinite(value)) return '—';
  return value >= 1e9 ? `${(value / 1e9).toFixed(2)} GB` : `${(value / 1e6).toFixed(0)} MB`;
}
const duration = milliseconds => {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};
const active = job => job && ['loading', 'running', 'saving'].includes(job.status);
const displayedJob = () => state.history.find(job => job.id === (state.activeJobId || state.displayJobId));
const statusName = status => ({ loading: '모델 로딩', running: '생성 중', saving: '저장 중', completed: '완료', failed: '실패', cancelled: '중단', interrupted: '서버 중단' })[status] || status;
const jobDate = value => new Date(value).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function renderModels() {
  const modelLocked = !!state.activeJobId || state.analysisBusy || ['loading', 'ready', 'generating', 'stopping'].includes(state.engine?.phase);
  $('#main-model').disabled = modelLocked;
  const current = $('#main-model').value;
  const mains = state.models.filter(model => model.role === 'model');
  const auxiliary = state.models.filter(model => model.role !== 'model');
  const available = mains.filter(model => model.exists && model.supported);
  $('#main-model').innerHTML = available.length ? available.map(model => `<option value="${model.id}">${escape(model.name)} · ${escape(model.source)}</option>`).join('') : '<option value="">사용 가능한 모델이 없습니다</option>';
  const loaded = modelLocked && available.find(model => state.engine?.modelIds.includes(model.id));
  const chosen = loaded?.id || state.modelOverrides.model || current || available.find(model => model.selected)?.id;
  $('#main-model').value = available.some(model => model.id === chosen) ? chosen : available.find(model => model.selected)?.id || available[0]?.id || '';
  const profile = selectedProfile();
  const configurationProfile = mains.find(model => model.selected)?.profile || profile;
  const readyAux = profile.roles.filter(role => auxiliary.some(model => model.role === role && model.family === profile.id && model.exists));
  $('#model-ready').classList.toggle('warn', readyAux.length !== profile.roles.length || !state.engineReady);
  $('#model-ready').innerHTML = `<i></i>${state.engineReady ? `보조 모델 ${readyAux.length}/${profile.roles.length} 준비 · CPU offload 활성` : '실행 엔진 준비 필요 · setup.cmd를 실행하세요'}`;
  $('#steps').readOnly = !!profile.fixedSteps;
  if (!current || profile.fixedSteps) $('#steps').value = profile.steps;
  $('#steps').title = profile.fixedSteps ? 'Turbo는 고정 8스텝 스케줄을 사용합니다.' : '';
  for (const key of ['width', 'height']) $(`#${key}`).step = profile.multiple;
  $('#page-editor .version-pill').textContent = profile.badge;
  $('.sidebar .version').textContent = profile.name;
  $('.empty-tag').textContent = `POWERED BY ${profile.name.toUpperCase()}`;
  $('#main-model-count').textContent = mains.length;
  $('#aux-model-count').textContent = auxiliary.length;
  $('#model-summary').innerHTML = [
    ['메인 모델', `${mains.filter(model => model.exists).length}개`, '로컬 이미지 모델'],
    ['보조 모델 구성', `${readyAux.length} / ${profile.roles.length}`, profile.roles.includes('vision_encoder') ? 'VAE · Text · Vision' : 'VAE · Text'],
    ['실행 장치', escape(state.backend || '미설정'), state.engineReady ? '실행 엔진 준비 완료' : '실행 엔진 준비 필요']
  ].map(([label, value, note]) => `<div class="summary-card"><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`).join('');
  const row = model => `<div class="model-row ${model.selected ? 'selected' : ''}"><div class="model-file-icon">${icon(model.role === 'model' ? 'layers' : 'cpu')}</div><div><div class="model-name"><strong title="${escape(model.name)}">${escape(model.name)}</strong><span class="tag ${model.selected ? 'accent' : ''}">${escape(model.roleName)}</span></div><div class="model-path" title="${escape(model.path)}">${escape(model.path)}</div></div><div class="model-size">${model.exists ? bytes(model.bytes) : '—'}<small>${escape(model.source)}</small></div><div class="model-status ${!model.exists ? 'missing' : !model.supported ? 'unsupported' : ''}" title="${escape(model.reason)}"><i></i>${!model.exists ? '파일 없음' : !model.supported ? '현재 미지원' : model.profile && !model.ready ? '보조 모델 필요' : model.role !== 'model' && model.family !== configurationProfile.id ? '다른 모델용' : '사용 가능'}</div><div class="model-actions"><button class="model-use ${model.selected ? 'is-selected' : ''}" data-select-model="${model.id}" data-role="${model.role}" ${!model.exists || !model.supported || model.selected || modelLocked || (model.role !== 'model' && model.family !== configurationProfile.id) ? 'disabled' : ''}>${model.selected ? '사용 중' : '선택'}</button>${model.source === '외부 경로' ? `<button type="button" class="model-delete" data-remove-model="${model.id}" data-role="${model.role}" aria-label="외부 모델 경로 삭제: ${escape(model.name)}" title="${model.selected ? '다른 모델 선택 후 삭제' : '목록에서 삭제 · 원본 파일 보존'}" ${model.selected ? 'disabled' : ''}>${icon('trash')}</button>` : ''}</div></div>`;
  $('#main-model-list').innerHTML = mains.length ? mains.map(row).join('') : '<div class="list-empty">메인 모델 파일 경로를 등록하세요.</div>';
  $('#aux-model-list').innerHTML = auxiliary.length ? auxiliary.map(row).join('') : '<div class="list-empty">보조 모델 파일 경로를 등록하세요.</div>';
  renderMaskControls(); renderGenerateButton();
}

function release(image) { if (image?.uploadFile) URL.revokeObjectURL(image.url); }

async function imageFile(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('이미지는 한 장에 20MB 이하로 선택하세요.');
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/bmp', 'image/x-ms-bmp'].includes(file.type)) throw new Error('PNG, JPG, WebP, BMP 이미지를 선택하세요.');
  const url = URL.createObjectURL(file);
  try {
    const dimensions = await imageDimensions(url);
    return { uploadFile: file, url, originalName: file.name, ...dimensions };
  } catch (error) { URL.revokeObjectURL(url); throw error; }
}

async function setMain(file) {
  if (!file) return;
  try { const image = await imageFile(file); release(state.main); clearMask(); state.main = image; state.inputSource = 'input'; state.displayJobId = null; renderImages(); renderPreview(); }
  catch (error) { toast(error.message); }
}

function imageDimensions(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error('원본 이미지의 크기를 읽을 수 없습니다.'));
    image.src = url;
  });
}

function syncSize(axis = 'width', commit = true) {
  const mode = $('#size-mode').value;
  const multiple = selectedProfile().multiple;
  for (const key of ['width', 'height']) $(`#${key}`).readOnly = mode === 'original';
  const source = state.main?.width ? `원본 ${state.main.width} × ${state.main.height}px. ` : '';
  state.sizeError = null;
  try {
    if (mode === 'manual') $('#size-note').textContent = `${source}${multiple}px 단위 · 최대 8192px. 큰 이미지는 메모리 사용량이 증가합니다.`;
    else {
      const size = imageSize(mode, state.main, { width: $('#width').value, height: $('#height').value }, axis, multiple);
      for (const key of ['width', 'height']) if (commit || key !== axis) $(`#${key}`).value = size[key];
      $('#size-note').textContent = `${source}생성 ${size.width} × ${size.height}px · 가까운 ${multiple}px 단위로 보정합니다.${mode === 'ratio' ? ' 너비 또는 높이를 바꾸면 다른 값이 연동됩니다.' : ' 큰 원본은 메모리 사용량이 증가합니다.'}`;
    }
  } catch (error) { state.sizeError = error.message; $('#size-note').textContent = error.message; }
  $('#size-note').classList.toggle('warn', !!state.sizeError);
  renderGenerateButton();
}

function renderImages() {
  $('#main-drop').hidden = !!state.main;
  $('#main-preview').hidden = !state.main;
  $('#main-preview').innerHTML = state.main ? `<img src="${escape(state.main.url)}" alt="선택한 메인 이미지">${state.mask && $('#preserve-original').checked ? `<img class="mask-overlay" src="${escape(state.mask.url)}" alt="선택한 수정 영역">` : ''}<button type="button" class="image-remove" data-remove-main aria-label="메인 이미지 제거">${icon('close')}</button><span class="image-name">${escape(state.main.originalName)}</span>` : '';
  $('#reference-row').innerHTML = [0, 1].map(index => {
    const image = state.references[index];
    return image ? `<div class="reference-slot"><img src="${escape(image.url)}" alt="참고 이미지 ${index + 1}"><span class="reference-number">이미지 ${index + 2}</span><button type="button" class="image-remove" data-remove-reference="${index}" aria-label="참고 이미지 ${index + 1} 제거">${icon('close')}</button></div>` : `<label class="reference-slot" for="reference-file" role="button" tabindex="0" data-add-reference aria-label="참고 이미지 ${index + 1} 추가">${icon('plus')}<span>참고 이미지 추가</span></label>`;
  }).join('');
  renderMaskControls();
  syncSize();
}

function renderGenerateButton() {
  const busy = !!state.activeJobId || state.creating || state.analysisBusy;
  const profile = selectedProfile();
  const auxiliaryReady = profile.roles.every(role => state.models.some(model => model.role === role && model.family === profile.id && model.exists));
  $('#generate-button').disabled = busy || !state.connected || !state.engineReady || !auxiliaryReady || !!state.sizeError || (!!state.main && $('#preserve-original').checked && !state.mask);
  $('#generate-button').innerHTML = `${busy ? '<span class="busy-spinner"></span>' : icon('sparkles')}<span>${state.creating ? '이미지 업로드 중' : state.analysisBusy ? '이미지 분석 중' : state.activeJobId ? '이미지 생성 중' : '이미지 생성'}</span><span class="button-arrow">↗</span>`;
  renderEngine();
}

function renderPreview() {
  const job = displayedJob();
  const original = job?.input.url || state.main?.url;
  const result = job?.outputUrl;
  const source = state.view === 'original' ? original : result || original;
  const compare = state.view === 'compare';
  const image = $('#result-image');
  image.hidden = compare || !source;
  $('#preview-empty').hidden = compare || !!source;
  if (source && image.getAttribute('src') !== source) image.src = source;
  $('#image-caption').hidden = compare || !source;
  $('#image-caption').textContent = state.view === 'original' || !result ? 'MAIN IMAGE' : 'GENERATED IMAGE';
  $('#download-result').hidden = !result;
  $('#result-edit-actions').hidden = !result;
  $('#edit-result').disabled = !!state.activeJobId || state.creating;
  if (result) $('#download-result').href = `${result}?download=1`;
  for (const view of ['result', 'original', 'compare']) {
    $(`#view-${view}`).classList.toggle('active', state.view === view);
    $(`#view-${view}`).setAttribute('aria-pressed', String(state.view === view));
  }
  $('#compare-preview').hidden = !compare;
  $('#preview-canvas').classList.toggle('is-comparing', compare);
  for (const [name, url] of [['original', original], ['result', result]]) {
    const target = $(`#compare-${name}`);
    target.hidden = !url;
    $(`#compare-${name}-empty`).hidden = !!url;
    if (url && target.getAttribute('src') !== url) target.src = url;
  }
  $('#preview-status').textContent = job ? statusName(job.status) : state.main ? '메인 이미지 선택됨' : '작업 대기 중';
  const preserve = job ? job.preserveOriginal : $('#preserve-original').checked;
  const previewWidth = job?.outputWidth || job?.width || (preserve && state.main?.width) || $('#width').value;
  const previewHeight = job?.outputHeight || job?.height || (preserve && state.main?.height) || $('#height').value;
  $('#preview-size').textContent = `${previewWidth} × ${previewHeight} px${preserve ? ' · 원본 보존' : ''}`;
  renderProgress();
}

function renderProgress() {
  const job = displayedJob();
  $('#progress-title').textContent = job?.stage || '생성할 준비가 되었습니다';
  $('#progress-description').textContent = job?.error || (job ? active(job) ? (job.status === 'loading' ? '모델과 인코더를 메모리에 준비하고 있습니다.' : `${job.step} / ${job.steps} 스텝 · ${job.references.length ? `참고 이미지 ${job.references.length}장` : '단일 이미지 편집'}`) : `${job.outputWidth || job.width} × ${job.outputHeight || job.height} · ${job.steps} 스텝 · 시드 ${job.seed}` : '이미지와 프롬프트를 입력해 시작하세요.');
  $('#status-orb').className = `status-orb ${active(job) ? 'running' : job?.status || ''}`;
  $('#cancel-job').hidden = !active(job);
  $('#progress-fill').style.width = `${job?.progress || 0}%`;
  $('#progress-fill').classList.toggle('indeterminate', job?.status === 'loading');
  $('#progress-percent').textContent = job?.status === 'loading' ? '로딩 중' : job ? `${job.progress}%` : '—';
  $('#progress-stage').textContent = job ? { loading: 'LOADING MODELS', running: 'SAMPLING', saving: 'SAVING', completed: 'COMPLETED', failed: 'FAILED', cancelled: 'CANCELLED', interrupted: 'INTERRUPTED' }[job.status] : 'READY';
  const log = job?.logs.join('\n') || '실행을 시작하면 엔진 로그가 표시됩니다.';
  const element = $('#engine-log');
  if (element.textContent !== log) { const bottom = element.scrollHeight - element.scrollTop - element.clientHeight < 60; element.textContent = log; if (bottom) element.scrollTop = element.scrollHeight; }
  renderElapsed();
  renderGenerateButton();
}

function renderElapsed() {
  const job = displayedJob();
  $('#elapsed-time').textContent = job ? duration(new Date(job.finishedAt || Date.now()) - new Date(job.startedAt)) : '00:00';
}

function renderResources() {
  renderEngine();
  const resource = state.resources;
  const gpu = resource.gpus?.[0];
  const memory = resource.memoryUsed / 1024 ** 3;
  const totalMemory = resource.memoryTotal / 1024 ** 3;
  const percent = value => Number.isFinite(value) ? `${Math.round(value)}` : '—';
  const cards = [
    ['cpu', 'CPU', percent(resource.cpu), '%', `${resource.cores || '—'} logical cores`, resource.cpu],
    ['gpu', 'GPU', percent(gpu?.utilization), '%', gpu?.temperature != null ? `${gpu.temperature}°C · ${gpu.power != null ? `${gpu.power.toFixed(0)} W` : '전력 측정 불가'}` : '측정값 없음', gpu?.utilization],
    ['memory', 'RAM', Number.isFinite(memory) ? memory.toFixed(1) : '—', 'GB', Number.isFinite(totalMemory) ? `/ ${totalMemory.toFixed(1)} GB` : '측정 중', resource.memoryUsed / resource.memoryTotal * 100],
    ['memory', 'VRAM', gpu?.memoryUsed != null ? (gpu.memoryUsed / 1024).toFixed(1) : '—', 'GB', gpu?.memoryTotal ? `/ ${(gpu.memoryTotal / 1024).toFixed(1)} GB` : '측정값 없음', gpu?.memoryTotal ? gpu.memoryUsed / gpu.memoryTotal * 100 : null]
  ];
  $('#resource-grid').innerHTML = cards.map(([symbol, label, value, unit, sub]) => `<div class="resource-card"><div class="resource-label">${icon(symbol)}${label}</div><div class="resource-value">${value}<small>${unit}</small></div><div class="resource-sub">${escape(sub)}</div><div class="resource-meter"><span></span></div></div>`).join('');
  all('.resource-meter span').forEach((element, index) => { element.style.width = `${Number.isFinite(cards[index][5]) ? Math.min(100, cards[index][5]) : 0}%`; });
  $('#resource-caption').textContent = resource.gpuError || `시스템 전체 사용량 · ${resource.sampledAt ? new Date(resource.sampledAt).toLocaleTimeString('ko-KR') : '측정 중'}`;
  $('#sidebar-gpu').textContent = gpu?.name?.replace('NVIDIA GeForce ', '') || 'GPU 측정값 없음';
}

function renderEngine() {
  const engine = state.engine || { mode: 'normal', phase: 'stopped' };
  const busy = !!state.activeJobId || state.creating || state.analysisBusy || state.engineChanging || engine.phase === 'stopping';
  const names = { stopped: '미로드', loading: '로딩 중', ready: '준비됨', generating: '처리 중', stopping: '중지 중', error: '로드 실패' };
  const elapsed = engine.phase === 'loading' && engine.startedAt ? ` ${Math.floor((Date.now() - new Date(engine.startedAt)) / 1000)}초` : '';
  const normalJob = engine.mode === 'normal' && state.activeJobId ? displayedJob() : null;
  $('#engine-mode').value = engine.mode;
  $('#engine-mode').disabled = busy || !state.connected;
  $('#engine-mode-compact').disabled = busy || !state.connected;
  $('#engine-mode-compact').textContent = engine.mode === 'standby' ? '대기' : '일반';
  $('#engine-mode-compact').title = engine.mode === 'standby' ? '스탠바이 모드 · 클릭하여 일반 모드로 전환' : '일반 모드 · 클릭하여 스탠바이 모드로 전환';
  $('#engine-mode-compact').setAttribute('aria-label', $('#engine-mode-compact').title);
  $('#engine-status').textContent = normalJob ? normalJob.stage : `${names[engine.phase]}${elapsed}`;
  $('#engine-status').title = engine.error || $('#engine-status').textContent;
  $('#engine-model-name').textContent = engine.modelName || normalJob?.models.model.name || '';
  $('#engine-model-name').title = $('#engine-model-name').textContent;
  $('#engine-load').disabled = busy || !state.connected || engine.mode !== 'standby' || !engine.available || !state.models.find(model => model.id === $('#main-model').value)?.ready || ['loading', 'ready', 'generating'].includes(engine.phase);
  $('#engine-stop').disabled = busy || !state.connected || !['loading', 'ready', 'error'].includes(engine.phase);
  $('#engine-mode-hint').textContent = engine.error || (engine.mode === 'standby' ? '생성 후 모델 유지 · 미로드 시 자동 로드' : '생성할 때 로드 · 완료 후 자동 해제');
  $('.engine-controls').dataset.phase = engine.phase;
}

function renderHistory() {
  $('#history-count').textContent = state.history.length;
  $('#all-count').textContent = state.history.length;
  $('#favorite-count').textContent = state.history.filter(job => job.favorite).length;
  const list = state.history.filter(job => state.filter === 'all' || job.favorite);
  $('#history-grid').innerHTML = list.length ? list.map(job => `<article class="history-card"><div class="history-image"><img src="${escape(job.outputUrl || job.input.url)}" alt="${escape(job.title)}" loading="lazy"><span class="tag ${job.status === 'completed' ? 'green' : active(job) ? 'accent' : 'warn'}">${escape(statusName(job.status))}</span><button class="favorite-button ${job.favorite ? 'active' : ''}" data-favorite="${job.id}" aria-label="${job.favorite ? '별표 해제' : '별표 표시'}" aria-pressed="${job.favorite}">${icon('star')}</button></div><div class="history-body"><div class="history-title-row"><h3 title="${escape(job.prompt)}">${escape(job.title)}</h3><button class="icon-button" data-menu="${job.id}" aria-label="실행 메뉴" aria-expanded="${state.openMenu === job.id}">⋯</button></div><div class="history-date">${jobDate(job.createdAt)}</div><div class="history-metadata"><span>${job.outputWidth || job.width} × ${job.outputHeight || job.height} <i>·</i> ${job.steps} steps</span><span>${job.finishedAt ? duration(new Date(job.finishedAt) - new Date(job.startedAt)) : '진행 중'}</span></div></div>${state.openMenu === job.id ? `<div class="history-menu"><button data-show-job="${job.id}">${icon('image')}결과 보기</button><button data-reuse-job="${job.id}">${icon('edit')}편집하여 다시 생성</button><button data-rename-job="${job.id}">${icon('sliders')}이름 변경</button>${job.outputUrl ? `<a href="${job.outputUrl}?download=1">${icon('download')}결과 다운로드</a>` : ''}<button class="delete" data-delete-job="${job.id}" ${active(job) ? 'disabled' : ''}>${icon('trash')}기록 삭제</button></div>` : ''}</article>`).join('') : `<div class="list-empty">${icon(state.filter === 'favorites' ? 'star' : 'history')}<h3>${state.filter === 'favorites' ? '아직 별표 표시한 기록이 없습니다' : '첫 번째 편집을 시작해 보세요'}</h3><p>${state.filter === 'favorites' ? '마음에 드는 결과의 별표를 눌러 이곳에 모아보세요.' : '생성한 이미지와 편집 설정이 자동으로 저장됩니다. 이전 작업을 불러와 새로운 버전을 만들 수 있습니다.'}</p><button class="button secondary" data-page="editor">이미지 편집으로 이동 ↗</button></div>`;
}

function resetEditor() {
  state.inputSource = 'input';
  release(state.main);
  clearMask();
  state.references.forEach(release);
  state.main = null; state.references = []; state.sourceJobId = null; state.displayJobId = null; state.modelOverrides = {}; state.view = 'result';
  $('#generation-form').reset();
  $('#main-file').value = ''; $('#reference-file').value = '';
  $('#prompt-count').textContent = '0 / 8,000'; $('#editor-message').textContent = '';
  state.originalPrompt = null; $('#restore-prompt').hidden = true;
  groundMessage('');
  renderModels(); renderImages(); renderPreview();
}

async function reuseJob(id, useResult = false) {
  const job = state.history.find(job => job.id === id);
  if (!job || (useResult && (!job.outputUrl || state.activeJobId || state.creating))) return;
  if (['loading', 'ready', 'generating', 'stopping'].includes(state.engine?.phase) && Object.values(job.models).some(model => !state.engine.modelIds.includes(model.id))) { toast('다른 모델의 실행입니다. 모델 중지 후 불러오세요.'); return; }
  resetEditor();
  state.main = useResult ? { url: job.outputUrl, originalName: `result-${id.slice(0, 8)}.png` } : { ...job.input };
  state.references = job.references.map(image => ({ ...image })); state.sourceJobId = id; state.displayJobId = useResult ? null : id;
  state.inputSource = useResult ? 'output' : 'input';
  state.mask = !useResult && job.mask ? { ...job.mask, reuse: true } : null;
  $('#preserve-original').checked = !!job.preserveOriginal;
  state.modelOverrides = Object.fromEntries(Object.entries(job.models).map(([role, value]) => [role, value.id]));
  for (const key of ['prompt', 'width', 'height', 'steps', 'seed']) $(`#${key}`).value = job[key];
  $('#size-mode').value = job.sizeMode || 'manual';
  $('#prompt-count').textContent = `${job.prompt.length.toLocaleString()} / 8,000`;
  $('#editor-message').textContent = useResult ? `결과 이미지를 새 메인 이미지로 불러왔습니다. 프롬프트를 수정하고 생성하세요.${job.preserveOriginal ? ' 수정 영역은 다시 지정해주세요.' : ''}` : '이전 실행을 불러왔습니다. 내용을 수정하고 새로 생성하세요.';
  renderModels(); renderImages(); renderPreview(); showPage('editor');
  const main = state.main;
  const dimensions = await imageDimensions(main.url);
  if (state.main === main) { Object.assign(main, dimensions); renderMaskControls(); syncSize(); renderPreview(); }
}

async function refreshState() {
  const value = await api('/api/state');
  Object.assign(state, value);
  analysisUI.update(value.analysis);
  analysisHistoryUI.render(value.analysisHistory);
  state.connected = true;
  $('#connection-dot').classList.remove('offline'); $('#connection-text').textContent = '로컬 서버 연결됨';
  renderModels(); renderHistory(); renderResources(); renderPreview();
}

$('#generation-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.creating || state.activeJobId) return;
  if (!state.main) { $('#editor-message').textContent = '먼저 수정할 메인 이미지를 선택하세요.'; $('#main-drop').focus(); return; }
  if ($('#preserve-original').checked && !state.mask) { $('#editor-message').textContent = '수정할 영역을 먼저 지정해주세요.'; return; }
  syncSize();
  if (state.sizeError) { $('#editor-message').textContent = state.sizeError; return; }
  state.creating = true; $('#editor-message').textContent = ''; renderGenerateButton();
  try {
    const form = new FormData();
    for (const key of ['prompt', 'width', 'height', 'steps', 'seed']) form.append(key, $(`#${key}`).value);
    form.append('sizeMode', $('#size-mode').value);
    form.append('preserveOriginal', String($('#preserve-original').checked));
    if ($('#preserve-original').checked && state.mask?.blob) form.append('editMask', state.mask.blob, 'mask.png');
    if ($('#preserve-original').checked && state.mask?.reuse) form.append('reuseMask', 'true');
    form.append('model', $('#main-model').value);
    for (const role of ['vae', 'text_encoder', 'vision_encoder']) if (state.modelOverrides[role]) form.append(role, state.modelOverrides[role]);
    if (state.main.uploadFile) form.append('mainImage', state.main.uploadFile);
    if (state.sourceJobId) form.append('sourceJobId', state.sourceJobId);
    form.append('sourceImage', state.inputSource || 'input');
    form.append('retainedReferences', JSON.stringify(state.references.filter(image => !image.uploadFile).map(image => image.file)));
    for (const image of state.references) if (image.uploadFile) form.append('referenceImages', image.uploadFile);
    const job = await api('/api/jobs', { method: 'POST', body: form });
    const index = state.history.findIndex(item => item.id === job.id);
    if (index < 0) state.history.unshift(job); else if (active(state.history[index])) state.history[index] = job;
    state.displayJobId = job.id;
    if (active(state.history.find(item => item.id === job.id))) state.activeJobId = job.id;
    state.view = 'result'; renderHistory(); renderPreview();
  } catch (error) { $('#editor-message').textContent = error.message; }
  finally { state.creating = false; renderGenerateButton(); }
});

$('#prompt').addEventListener('input', () => { $('#prompt-count').textContent = `${$('#prompt').value.length.toLocaleString()} / 8,000`; });
function setPrompt(text) {
  $('#prompt').value = text;
  $('#prompt-count').textContent = `${text.length.toLocaleString()} / 8,000`;
}
function rewriteMessage(text, error = false) {
  $('#rewrite-message').textContent = text;
  $('#rewrite-message').classList.toggle('error', error);
}
// A main image reused from history has no local file, only a server URL.
async function mainImage() { return state.main.uploadFile || (await fetch(state.main.url)).blob(); }
$('#rewrite-prompt').addEventListener('click', async () => {
  const prompt = $('#prompt').value.trim();
  if (!state.main) return rewriteMessage('먼저 메인 이미지를 선택하세요.', true);
  if (!prompt) return rewriteMessage('편집 프롬프트를 먼저 입력하세요.', true);
  const button = $('#rewrite-prompt');
  button.disabled = true; button.textContent = '영어로 바꾸는 중';
  rewriteMessage('재작성 모델을 띄우고 사진을 보는 중입니다. 보통 10초 안팎 걸립니다.');
  const started = Date.now();
  try {
    const image = await mainImage();
    const form = new FormData();
    form.append('prompt', prompt);
    form.append('image', image, state.main.originalName || 'image');
    const { prompt: english } = await api('/api/rewrite', { method: 'POST', body: form });
    state.originalPrompt = prompt;
    setPrompt(english);
    $('#restore-prompt').hidden = false;
    rewriteMessage(`영어로 바꿨습니다 (${Math.round((Date.now() - started) / 1000)}초). 원문: ${prompt}`);
  } catch (error) {
    rewriteMessage(error.message, true);
  } finally {
    button.disabled = false; button.textContent = '영어로 다시 쓰기';
  }
});
$('#restore-prompt').addEventListener('click', () => {
  if (state.originalPrompt === null) return;
  setPrompt(state.originalPrompt);
  state.originalPrompt = null;
  $('#restore-prompt').hidden = true;
  rewriteMessage('원문으로 되돌렸습니다.');
});
function groundMessage(text, error = false) {
  $('#ground-message').textContent = text;
  $('#ground-message').classList.toggle('error', error);
}
$('#ground-mask').addEventListener('click', async () => {
  const prompt = $('#prompt').value.trim();
  if (!prompt) return groundMessage('편집 프롬프트를 먼저 입력하세요.', true);
  // The box experiments used the rewritten English request; Korean requests were never checked.
  if (/[가-힣]/.test(prompt)) return groundMessage('먼저 "영어로 다시 쓰기"로 지시를 영어로 바꾼 뒤 누르세요.', true);
  const button = $('#ground-mask');
  state.grounding = true; button.disabled = true; button.textContent = '영역 찾는 중';
  groundMessage('사진에서 지울 물체와 새 물체가 놓일 자리를 찾는 중입니다.');
  const started = Date.now();
  try {
    const form = new FormData();
    form.append('prompt', prompt);
    form.append('image', await mainImage(), state.main.originalName || 'image');
    const { boxes } = await api('/api/ground', { method: 'POST', body: form });
    if (!boxes.length) return groundMessage('지울 물체나 놓을 자리를 찾지 못했습니다. "수정 영역 지정"에서 브러시로 칠하세요.', true);
    const mask = await boxMask(state.main, boxes);
    clearMask(); state.mask = mask;
    groundMessage(`박스 ${boxes.length}개로 영역을 칠했습니다 (${Math.round((Date.now() - started) / 1000)}초): ${boxes.map(item => item.label).join(', ')}. 고치려면 "수정 영역 지정"을 누르세요.`);
  } catch (error) {
    groundMessage(error.message, true);
  } finally {
    state.grounding = false; button.textContent = '영역 자동 지정';
    renderImages();
  }
});
function applyProfileDefaults() {
  const profile = selectedProfile();
  $('#steps').value = profile.steps;
  if ($('#size-mode').value === 'manual') for (const key of ['width', 'height']) $(`#${key}`).value = Math.max(64, Math.min(8192, Math.round(Number($(`#${key}`).value) / profile.multiple) * profile.multiple));
  syncSize(); renderMaskControls(); renderPreview();
}
$('#main-model').addEventListener('change', () => { state.modelOverrides = { model: $('#main-model').value }; renderModels(); applyProfileDefaults(); });
$('#main-file').addEventListener('change', async event => { await setMain(event.target.files[0]); event.target.value = ''; });
$('#reference-file').addEventListener('change', async event => {
  try {
    const files = [...event.target.files];
    if (state.references.length + files.length > 2) throw new Error('참고 이미지는 최대 2장까지 선택할 수 있습니다.');
    for (const file of files) state.references.push(await imageFile(file));
    renderImages();
  } catch (error) { toast(error.message); renderImages(); }
  event.target.value = '';
});
for (const type of ['dragover', 'dragleave', 'drop']) $('#main-drop').addEventListener(type, event => {
  event.preventDefault();
  $('#main-drop').classList.toggle('dragover', type === 'dragover');
  if (type === 'drop') setMain(event.dataTransfer.files[0]);
});
$('#main-drop').addEventListener('keydown', event => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); $('#main-file').click(); } });
$('#reference-row').addEventListener('keydown', event => { if (event.target.hasAttribute('data-add-reference') && ['Enter', ' '].includes(event.key)) { event.preventDefault(); $('#reference-file').click(); } });
$('#random-seed').addEventListener('click', () => { $('#seed').value = Math.floor(Math.random() * 2147483647); });
$('#reset-editor').addEventListener('click', resetEditor);
$('#edit-mask').addEventListener('click', async () => { try { await maskEditor.open(state.main, state.mask); } catch (error) { toast(error.message); } });
$('#preserve-original').addEventListener('change', renderImages);
$('#remove-mask').addEventListener('click', () => { clearMask(); renderImages(); });
$('#view-original').addEventListener('click', () => { state.view = 'original'; renderPreview(); });
$('#view-result').addEventListener('click', () => { state.view = 'result'; renderPreview(); });
$('#edit-result').addEventListener('click', async () => { try { await reuseJob(displayedJob()?.id, true); } catch (error) { toast(error.message); } });
$('#view-compare').addEventListener('click', () => { state.view = 'compare'; renderPreview(); });
$('#size-mode').addEventListener('change', () => { syncSize(); renderPreview(); });
for (const id of ['width', 'height']) {
  $(`#${id}`).addEventListener('input', () => { syncSize(id, false); renderPreview(); });
  $(`#${id}`).addEventListener('change', () => { syncSize(id); renderPreview(); });
}
$('#cancel-job').addEventListener('click', async () => { try { await api(`/api/jobs/${state.activeJobId}/cancel`, { method: 'POST' }); toast('작업 중단을 요청했습니다.'); } catch (error) { toast(error.message); } });
async function engineAction(endpoint, method, body = {}) {
  state.engineChanging = true; renderEngine();
  try { state.engine = await api(endpoint, { method, body }); renderModels(); }
  catch (error) { toast(error.message); }
  finally { state.engineChanging = false; renderEngine(); }
}
$('#engine-mode').addEventListener('change', event => engineAction('/api/engine/mode', 'PATCH', { mode: event.target.value }));
$('#engine-mode-compact').addEventListener('click', () => engineAction('/api/engine/mode', 'PATCH', { mode: state.engine?.mode === 'standby' ? 'normal' : 'standby' }));
$('#engine-load').addEventListener('click', () => engineAction('/api/engine/load', 'POST', { ...state.modelOverrides, model: $('#main-model').value }));
$('#engine-stop').addEventListener('click', () => engineAction('/api/engine/stop', 'POST'));
$('#scan-models').addEventListener('click', async event => { const button = event.currentTarget; button.disabled = true; try { state.models = await api('/api/models/scan', { method: 'POST' }); renderModels(); toast('모델 목록을 새로고침했습니다.'); } catch (error) { toast(error.message); } finally { button.disabled = false; } });
const openModelDialog = () => { $('#register-error').textContent = ''; $('#model-dialog').showModal(); };
let modelFolder;
let modelFolderParent;
async function loadModelFolder(directory) {
  $('#model-files-error').textContent = '';
  $('#model-files-list').textContent = '폴더를 읽고 있습니다…';
  try {
    const listing = await api(`/api/models/files${directory ? `?directory=${encodeURIComponent(directory)}` : ''}`);
    modelFolder = listing.directory;
    modelFolderParent = listing.parent;
    $('#model-folder-path').value = modelFolder;
    $('#model-folder-up').disabled = modelFolderParent === modelFolder;
    $('#model-files-list').innerHTML = listing.entries.length ? listing.entries.map(entry => `<button type="button" class="model-file-entry" ${entry.directory ? 'data-model-folder' : 'data-model-file'}="${escape(entry.path)}">${icon(entry.directory ? 'folder' : 'layers')}<span>${escape(entry.name)}</span>${entry.directory ? '<span>›</span>' : ''}</button>`).join('') : '<p>이 폴더에 선택할 모델 파일이나 하위 폴더가 없습니다.</p>';
  } catch (error) { $('#model-files-error').textContent = error.message; $('#model-files-list').textContent = ''; }
}
async function browseModelFile() {
  $('#model-files-dialog').showModal();
  await loadModelFolder(modelFolder);
}
$('#model-folder-form').addEventListener('submit', event => { event.preventDefault(); loadModelFolder($('#model-folder-path').value.trim()); });
$('#model-folder-up').addEventListener('click', () => loadModelFolder(modelFolderParent));
$('#model-files-list').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (button?.dataset.modelFolder) loadModelFolder(button.dataset.modelFolder);
  if (button?.dataset.modelFile) { $('#register-path').value = button.dataset.modelFile; $('#model-files-dialog').close(); }
});
$('#register-model').addEventListener('click', openModelDialog);
$('#browse-model').addEventListener('click', () => { openModelDialog(); browseModelFile(); });
$('#browse-model-path').addEventListener('click', browseModelFile);
$('#register-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter; button.disabled = true;
  try { state.models = await api('/api/models/register', { method: 'POST', body: { role: $('#register-role').value, path: $('#register-path').value.trim() } }); renderModels(); $('#model-dialog').close(); $('#register-path').value = ''; toast('모델 경로를 등록했습니다.'); }
  catch (error) { $('#register-error').textContent = error.message; }
  finally { button.disabled = false; }
});
$('#history-action-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!dialogAction) return;
  const button = event.submitter; button.disabled = true;
  try {
    if (dialogAction.type === 'delete') {
      await api(`/api/history/${dialogAction.id}`, { method: 'DELETE' });
      state.history = state.history.filter(job => job.id !== dialogAction.id);
      if (state.sourceJobId === dialogAction.id) resetEditor();
      if (state.displayJobId === dialogAction.id) state.displayJobId = null;
      toast('실행 기록을 삭제했습니다.');
    } else {
      const updated = await api(`/api/history/${dialogAction.id}`, { method: 'PATCH', body: { title: $('#history-title-input').value } });
      state.history = state.history.map(job => job.id === updated.id ? updated : job);
      toast('실행 이름을 변경했습니다.');
    }
    $('#history-dialog').close(); renderHistory(); renderPreview();
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});

document.addEventListener('click', async event => {
  const target = event.target.closest('button, a, [data-close-dialog]');
  if (!target) { if (state.openMenu) { state.openMenu = null; renderHistory(); } return; }
  if (target.dataset.page) {
    if (target.dataset.page === 'editor' && (state.sourceJobId || state.displayJobId) && !state.activeJobId && !state.creating) { resetEditor(); applyProfileDefaults(); }
    if (target.dataset.page === 'analysis') analysisUI.reset();
    showPage(target.dataset.page);
  }
  if (target.dataset.closeDialog) $(`#${target.dataset.closeDialog}`).close();
  if (target.hasAttribute('data-remove-main')) { release(state.main); clearMask(); state.main = null; state.displayJobId = null; renderImages(); renderPreview(); }
  if (target.dataset.removeReference !== undefined) { release(state.references[Number(target.dataset.removeReference)]); state.references.splice(Number(target.dataset.removeReference), 1); renderImages(); }
  if (target.dataset.filter) { state.filter = target.dataset.filter; all('[data-filter]').forEach(button => button.classList.toggle('active', button.dataset.filter === state.filter)); renderHistory(); }
  if (target.dataset.menu) { state.openMenu = state.openMenu === target.dataset.menu ? null : target.dataset.menu; renderHistory(); return; }
  try {
    if (target.dataset.removeModel) {
      target.disabled = true;
      state.models = await api(`/api/models/${target.dataset.removeModel}`, { method: 'DELETE' });
      if (state.modelOverrides[target.dataset.role] === target.dataset.removeModel) delete state.modelOverrides[target.dataset.role];
      renderModels(); toast('외부 모델 경로를 목록에서 삭제했습니다. 파일은 보존됩니다.');
    }
    if (target.dataset.selectModel) {
      target.disabled = true;
      state.models = await api('/api/models/selection', { method: 'PATCH', body: { role: target.dataset.role, id: target.dataset.selectModel } });
      state.modelOverrides = {};
      $('#main-model').value = '';
      renderModels(); if (target.dataset.role === 'model') applyProfileDefaults(); toast('실행 모델 구성을 변경했습니다.');
    }
    if (target.dataset.favorite) {
      const job = state.history.find(job => job.id === target.dataset.favorite);
      const updated = await api(`/api/history/${job.id}`, { method: 'PATCH', body: { favorite: !job.favorite } });
      state.history = state.history.map(job => job.id === updated.id ? updated : job); renderHistory();
    }
    if (target.dataset.showJob) { state.displayJobId = target.dataset.showJob; state.view = 'result'; renderPreview(); showPage('editor'); }
    if (target.dataset.reuseJob) await reuseJob(target.dataset.reuseJob);
    if (target.dataset.renameJob || target.dataset.deleteJob) {
      const type = target.dataset.deleteJob ? 'delete' : 'rename';
      const id = target.dataset.deleteJob || target.dataset.renameJob;
      const job = state.history.find(job => job.id === id);
      dialogAction = { type, id };
      $('#history-dialog-title').textContent = type === 'delete' ? '실행 기록을 삭제할까요?' : '실행 이름 변경';
      $('#history-dialog-description').textContent = type === 'delete' ? '이 실행의 결과와 입력 이미지 복사본이 함께 삭제됩니다. 원본 파일과 다른 실행 기록은 유지됩니다.' : '히스토리에서 찾기 쉬운 이름을 입력하세요.';
      $('#history-title-input').hidden = type === 'delete'; $('#history-title-input').required = type !== 'delete'; $('#history-title-input').value = job.title;
      $('#history-confirm').textContent = type === 'delete' ? '삭제' : '저장';
      $('#history-confirm').className = `button ${type === 'delete' ? 'danger' : 'primary'}`;
      $('#history-dialog').showModal();
    }
  } catch (error) { toast(error.message); renderModels(); }
  if (state.openMenu && !target.dataset.menu) { state.openMenu = null; renderHistory(); }
});

window.addEventListener('hashchange', () => showPage(location.hash.slice(1)));
renderImages(); renderResources(); showPage(location.hash.slice(1));
try {
  await refreshState();
  const events = new EventSource('/api/events');
  events.addEventListener('open', () => { refreshState().catch(error => toast(error.message)); });
  events.addEventListener('error', () => { state.connected = false; $('#connection-dot').classList.add('offline'); $('#connection-text').textContent = '재연결 중'; renderGenerateButton(); });
  events.addEventListener('resources', event => { state.resources = JSON.parse(event.data); renderResources(); });
  events.addEventListener('engine', event => { state.engine = JSON.parse(event.data); renderModels(); });
  events.addEventListener('analysis', event => analysisUI.update(JSON.parse(event.data)));
  events.addEventListener('analysis-history', event => analysisHistoryUI.render(JSON.parse(event.data)));
  events.addEventListener('job', event => {
    const job = JSON.parse(event.data);
    const index = state.history.findIndex(item => item.id === job.id);
    if (index < 0) state.history.unshift(job); else state.history[index] = job;
    if (active(job)) { state.activeJobId = job.id; state.displayJobId = job.id; }
    else if (state.activeJobId === job.id) { state.activeJobId = null; state.displayJobId = job.id; toast(job.status === 'completed' ? '이미지 생성이 완료되었습니다.' : job.stage); }
    renderHistory(); renderPreview();
  });
  events.addEventListener('deleted', event => { const { id } = JSON.parse(event.data); state.history = state.history.filter(job => job.id !== id); if (state.displayJobId === id) state.displayJobId = null; if (state.sourceJobId === id) resetEditor(); renderHistory(); renderPreview(); });
} catch (error) { $('#editor-message').textContent = error.message; $('#connection-text').textContent = '연결 실패 · 새로고침하세요'; $('#connection-dot').classList.add('offline'); }
setInterval(renderElapsed, 1000);
