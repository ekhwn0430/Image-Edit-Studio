export function renderAnalysisResult(container, job) {
  container.replaceChildren();
  const scope = document.createElement('p'); scope.className = 'analysis-help'; scope.textContent = job.scope === 'region' ? '선택 영역 기준 · 위치는 잘린 영역 안의 위치입니다.' : '전체 이미지 기준';
  container.append(scope);
  if (!job.result) { const message = document.createElement('p'); message.className = 'analysis-help'; message.textContent = job.error || job.stage; container.append(message); return; }
  const summary = document.createElement('p'); summary.className = 'analysis-summary'; summary.textContent = job.result.summary; container.append(summary);
  for (const object of job.result.objects) {
    const card = document.createElement('article'); card.className = 'analysis-object';
    const name = document.createElement('h3'); name.textContent = object.name;
    const position = document.createElement('span'); position.textContent = object.position;
    const description = document.createElement('p'); description.textContent = object.description;
    card.append(name, position, description); container.append(card);
  }
  if (!job.result.objects.length) { const empty = document.createElement('p'); empty.className = 'analysis-help'; empty.textContent = '명확하게 인식한 오브젝트가 없습니다. 영역을 조정하거나 다른 이미지를 선택하세요.'; container.append(empty); }
  const note = document.createElement('p'); note.className = 'analysis-help'; note.textContent = 'AI가 인식한 내용으로 실제 사물과 다를 수 있습니다.'; container.append(note);
}

export function setupAnalysis({ api, getMain, onBusy }) {
  const $ = id => document.getElementById(`analysis-${id}`);
  let file, url, region = null, selecting = false, start = null, busy = false, uploading = false, info = {}, job = null, jobId = null;
  function clearResult() { job = null; jobId = null; $('message').textContent = ''; $('results').replaceChildren(); const hint = document.createElement('p'); hint.className = 'analysis-help'; hint.textContent = '분석 버튼을 누르면 오브젝트 이름, 위치와 설명이 표시됩니다.'; $('results').append(hint); $('count').textContent = ''; }
  function reset() {
    if (busy || uploading) return;
    if (url) URL.revokeObjectURL(url);
    file = null; url = null; region = null; selecting = false; start = null;
    $('image').removeAttribute('src'); $('filename').textContent = ''; $('file').value = '';
    clearResult(); render();
  }
  function render() {
    const locked = busy || uploading;
    $('drop').hidden = !!file; $('preview').hidden = !file;
    $('scope').textContent = region ? '선택 영역' : '전체 이미지';
    $('selection').hidden = !region;
    if (region) Object.assign($('selection').style, { left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.width * 100}%`, height: `${region.height * 100}%` });
    $('stage').classList.toggle('selecting', selecting);
    for (const id of ['pick', 'region', 'clear', 'use-main', 'file']) $(id).disabled = locked || (['region', 'clear'].includes(id) && !file);
    $('run').disabled = locked || !file || !info.ready;
    $('run').textContent = locked ? uploading ? '이미지 준비 중' : '분석 중…' : region ? '선택 영역 분석' : '전체 이미지 분석';
    $('region').textContent = selecting ? '이미지에서 드래그하세요' : region ? '영역 다시 선택' : '영역 선택';
    $('cancel').hidden = !busy;
    $('model').textContent = info.reason || 'Qwen3-VL-8B · 로컬 분석 · 완료 후 모델 메모리 해제';
    onBusy(locked);
  }
  async function choose(next) {
    if (!next || busy || uploading) return;
    if (next.size > 20 * 1024 * 1024) throw new Error('이미지는 20MB 이하로 선택하세요.');
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/bmp', 'image/x-ms-bmp'].includes(next.type)) throw new Error('PNG, JPG, WebP, BMP 이미지를 선택하세요.');
    const nextUrl = URL.createObjectURL(next);
    try { const image = new Image(); image.src = nextUrl; await image.decode(); }
    catch { URL.revokeObjectURL(nextUrl); throw new Error('이미지를 읽을 수 없습니다.'); }
    if (url) URL.revokeObjectURL(url);
    file = next; url = nextUrl; region = null; selecting = false;
    $('image').src = url; $('filename').textContent = next.name;
    $('message').textContent = ''; clearResult(); render();
  }
  const report = error => { $('message').textContent = error.message; };
  $('file').addEventListener('change', async event => { try { await choose(event.target.files[0]); } catch (error) { report(error); } event.target.value = ''; });
  for (const id of ['pick', 'drop']) $(id).addEventListener('keydown', event => { if (id === 'drop' && ['Enter', ' '].includes(event.key)) { event.preventDefault(); if (!busy) $('file').click(); } });
  $('pick').addEventListener('click', () => $('file').click());
  for (const id of ['drop', 'preview']) {
    $(id).addEventListener('dragover', event => { event.preventDefault(); });
    $(id).addEventListener('drop', async event => { event.preventDefault(); try { await choose(event.dataTransfer.files[0]); } catch (error) { report(error); } });
  }
  $('use-main').addEventListener('click', async () => {
    const main = getMain();
    if (!main) return report(new Error('이미지 편집에서 메인 이미지를 먼저 선택하세요.'));
    try {
      if (main.uploadFile) { await choose(main.uploadFile); return; }
      const response = await fetch(main.url); if (!response.ok) throw new Error('편집 이미지를 읽을 수 없습니다.');
      const blob = await response.blob(); await choose(new File([blob], main.originalName || '편집 이미지.png', { type: blob.type }));
    } catch (error) { report(error); }
  });
  $('region').addEventListener('click', () => { selecting = true; region ||= { x: .25, y: .25, width: .5, height: .5 }; clearResult(); render(); $('stage').focus(); });
  $('clear').addEventListener('click', () => { region = null; selecting = false; clearResult(); render(); });
  const point = event => { const box = $('stage').getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)), y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) }; };
  $('stage').addEventListener('pointerdown', event => { if (!selecting || busy || event.button !== 0) return; event.preventDefault(); start = point(event); $('stage').setPointerCapture(event.pointerId); });
  $('stage').addEventListener('pointermove', event => {
    if (!start) return; const end = point(event);
    region = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }; render();
  });
  const end = event => {
    if (!start) return; start = null; selecting = false;
    if ($('stage').hasPointerCapture(event.pointerId)) $('stage').releasePointerCapture(event.pointerId);
    if (region.width < .005 || region.height < .005) { region = null; report(new Error('영역을 조금 더 크게 선택하세요.')); }
    render();
  };
  $('stage').addEventListener('pointerup', end); $('stage').addEventListener('pointercancel', end);
  $('stage').addEventListener('keydown', event => {
    if (!region || busy || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault(); const horizontal = ['ArrowLeft', 'ArrowRight'].includes(event.key), delta = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -.01 : .01;
    if (event.shiftKey) { const key = horizontal ? 'width' : 'height', offset = horizontal ? region.x : region.y; region[key] = Math.max(.01, Math.min(1 - offset, region[key] + delta)); }
    else { const key = horizontal ? 'x' : 'y', size = horizontal ? region.width : region.height; region[key] = Math.max(0, Math.min(1 - size, region[key] + delta)); }
    clearResult(); render();
  });
  function resultView() {
    $('count').textContent = `${job.result.objects.length}개`; renderAnalysisResult($('results'), job);
  }
  function update(value) {
    if (!value) return;
    info = value; busy = !!value.busy;
    if (value.job && value.job.id === jobId) { job = value.job; $('message').textContent = job.error || job.stage; if (job.result) resultView(); }
    else if (busy && !uploading) $('message').textContent = '이미지 분석이 진행 중입니다.';
    else if (!job && !uploading) $('message').textContent = '';
    render();
  }
  $('run').addEventListener('click', async () => {
    if (busy || uploading || !file) return;
    uploading = true; clearResult(); $('message').textContent = '분석할 이미지를 준비하고 있습니다.'; render();
    try { const body = new FormData(); body.set('image', file); if (region) body.set('region', JSON.stringify(region)); const value = await api('/api/analysis', { method: 'POST', body }); jobId = value.job.id; update(value); }
    catch (error) { report(error); }
    finally { uploading = false; render(); }
  });
  $('cancel').addEventListener('click', async () => { try { update(await api('/api/analysis/cancel', { method: 'POST' })); } catch (error) { report(error); } });
  return { update, reset };
}
