export function setupSidebar() {
  const toggle = document.querySelector('#sidebar-toggle');
  const handle = document.querySelector('#sidebar-resize');
  const key = 'house-edit-sidebar';
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key)) || {}; } catch { /* Use default layout if storage is unavailable. */ }
  let width = Number.isFinite(saved.width) ? Math.max(200, Math.min(360, saved.width)) : 224;
  let preference = typeof saved.collapsed === 'boolean' ? saved.collapsed : null;
  let collapsed;
  let dragging = false;
  const maxWidth = () => Math.max(200, Math.min(360, innerWidth - 180));
  const save = () => {
    try { localStorage.setItem(key, JSON.stringify({ width, collapsed: preference })); } catch { /* The current layout still works without storage. */ }
  };
  function render() {
    collapsed = preference ?? innerWidth <= 1000;
    const actualWidth = collapsed ? (innerWidth <= 540 ? 58 : 72) : Math.min(width, maxWidth());
    document.documentElement.style.setProperty('--sidebar-width', `${actualWidth}px`);
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? '사이드바 펼치기' : '사이드바 접기';
    toggle.setAttribute('aria-label', toggle.title);
    handle.hidden = collapsed;
    handle.setAttribute('aria-valuenow', String(actualWidth));
    handle.setAttribute('aria-valuemax', String(maxWidth()));
  }
  toggle.addEventListener('click', () => { preference = !collapsed; render(); save(); });
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('sidebar-resizing');
  });
  handle.addEventListener('pointermove', event => {
    if (!dragging) return;
    width = Math.max(200, Math.min(maxWidth(), Math.round(event.clientX)));
    render();
  });
  const finish = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('sidebar-resizing');
    save();
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('lostpointercapture', finish);
  handle.addEventListener('keydown', event => {
    const changes = { ArrowLeft: -16, ArrowRight: 16 };
    if (!(event.key in changes) && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const current = Math.min(width, maxWidth());
    width = event.key === 'Home' ? 200 : event.key === 'End' ? maxWidth() : Math.max(200, Math.min(maxWidth(), current + changes[event.key]));
    render(); save();
  });
  window.addEventListener('resize', render);
  render();
}
