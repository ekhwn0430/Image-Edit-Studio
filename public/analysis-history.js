import { renderAnalysisResult } from './analysis.js';

export function setupAnalysisHistory({ api }) {
  const $ = id => document.getElementById(`analysis-history-${id}`);
  const date = value => value ? new Date(value).toLocaleString('ko-KR') : '진행 중';
  function render(history = []) {
    $('count').textContent = history.length;
    $('grid').replaceChildren();
    if (!history.length) { const empty = document.createElement('div'); empty.className = 'list-empty'; empty.textContent = '아직 분석 기록이 없습니다. 이미지 분석을 실행하면 이곳에 저장됩니다.'; $('grid').append(empty); }
    for (const job of history) {
      const card = document.createElement('article'); card.className = 'panel analysis-history-card';
      const image = document.createElement('img'); image.src = job.previewUrl; image.alt = job.originalName; image.loading = 'lazy';
      const body = document.createElement('div'); body.className = 'analysis-body';
      const title = document.createElement('h3'); title.textContent = job.originalName;
      const metadata = document.createElement('p'); metadata.className = 'analysis-help'; metadata.textContent = `${job.scope === 'region' ? '영역 분석' : '전체 분석'} · ${job.stage} · 오브젝트 ${job.objectCount}개`;
      const time = document.createElement('p'); time.className = 'analysis-help'; time.textContent = date(job.startedAt);
      const summary = document.createElement('p'); summary.className = 'analysis-history-summary'; summary.textContent = job.summary || job.error || job.stage;
      const button = document.createElement('button'); button.type = 'button'; button.className = 'button secondary small'; button.textContent = '분석 내용 보기 ↗';
      button.addEventListener('click', async () => {
        button.disabled = true; $('error').textContent = '';
        try {
          const detail = await api(`/api/analysis/history/${job.id}`);
          $('title').textContent = detail.originalName;
          $('metadata').textContent = `${detail.scope === 'region' ? '영역 분석' : '전체 분석'} · ${detail.stage} · ${detail.width} × ${detail.height}px · ${detail.modelName}`;
          $('time').textContent = `시작 ${date(detail.startedAt)} · 완료 ${date(detail.finishedAt)}`;
          $('original').src = detail.inputUrl; $('preview').src = detail.previewUrl;
          $('preview-label').textContent = detail.crop ? '선택한 분석 영역' : '전체 분석 이미지';
          $('region').hidden = !detail.crop;
          if (detail.crop) Object.assign($('region').style, { left: `${detail.crop.left / detail.width * 100}%`, top: `${detail.crop.top / detail.height * 100}%`, width: `${detail.crop.width / detail.width * 100}%`, height: `${detail.crop.height / detail.height * 100}%` });
          renderAnalysisResult($('results'), detail); $('dialog').showModal();
        } catch (error) { $('error').textContent = error.message; }
        finally { button.disabled = false; }
      });
      body.append(title, metadata, time, summary, button); card.append(image, body); $('grid').append(card);
    }
  }
  return { render };
}
