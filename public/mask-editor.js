const load = url => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('수정 영역 편집용 이미지를 읽을 수 없습니다.'));
  image.src = url;
});

const MASK_SIDE = 1536;  // longest side of a mask canvas, same as the brush editor
const BOX_PAD = 0.02;  // share of the photo added around each box so shadows and fittings fall inside (scripts/make_masks.py)

/** Paints boxes on the 0-1000 grid into a mask in the brush editor's format. */
export async function boxMask(main, boxes) {
  const image = await load(main.url);
  const scale = Math.min(1, MASK_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ff9b6f';
  for (const { box: [x1, y1, x2, y2] } of boxes) {
    const left = Math.max(0, (x1 / 1000 - BOX_PAD) * canvas.width), top = Math.max(0, (y1 / 1000 - BOX_PAD) * canvas.height);
    const right = Math.min(canvas.width, (x2 / 1000 + BOX_PAD) * canvas.width), bottom = Math.min(canvas.height, (y2 / 1000 + BOX_PAD) * canvas.height);
    context.fillRect(left, top, right - left, bottom - top);
  }
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  return { blob, url: URL.createObjectURL(blob) };
}

export class MaskEditor {
  constructor(onApply) {
    this.dialog = document.querySelector('#mask-dialog');
    this.canvas = document.querySelector('#mask-canvas');
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    this.onApply = onApply;
    this.mode = 'brush';
    for (const button of document.querySelectorAll('[data-mask-tool]')) button.addEventListener('click', () => {
      this.mode = button.dataset.maskTool;
      for (const item of document.querySelectorAll('[data-mask-tool]')) item.classList.toggle('active', item === button);
    });
    document.querySelector('#mask-clear').addEventListener('click', () => this.context.clearRect(0, 0, this.canvas.width, this.canvas.height));
    document.querySelector('#mask-apply').addEventListener('click', async () => {
      const data = this.context.getImageData(0, 0, this.canvas.width, this.canvas.height).data;
      let selected = false;
      for (let index = 3; index < data.length; index += 4) if (data[index]) { selected = true; break; }
      if (!selected) { document.querySelector('#mask-error').textContent = '수정할 영역을 먼저 칠해주세요.'; return; }
      const blob = await new Promise(resolve => this.canvas.toBlob(resolve, 'image/png'));
      this.onApply({ blob, url: URL.createObjectURL(blob) });
      this.dialog.close();
    });
    this.canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      this.canvas.setPointerCapture(event.pointerId);
      this.last = this.point(event);
      this.paint(this.last, this.last);
      document.querySelector('#mask-error').textContent = '';
    });
    this.canvas.addEventListener('pointermove', event => {
      if (!this.last) return;
      const point = this.point(event);
      this.paint(this.last, point);
      this.last = point;
    });
    const end = event => { this.last = null; if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId); };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
    this.dialog.addEventListener('close', () => { this.last = null; });
  }

  point(event) {
    const rectangle = this.canvas.getBoundingClientRect();
    return { x: (event.clientX - rectangle.left) * this.canvas.width / rectangle.width, y: (event.clientY - rectangle.top) * this.canvas.height / rectangle.height };
  }

  paint(from, to) {
    const context = this.context;
    const radius = Number(document.querySelector('#mask-brush-size').value) * this.canvas.width / this.canvas.getBoundingClientRect().width / 2;
    context.save();
    context.globalCompositeOperation = this.mode === 'erase' ? 'destination-out' : 'source-over';
    context.strokeStyle = context.fillStyle = '#ff9b6f';
    context.lineWidth = radius * 2;
    context.lineCap = context.lineJoin = 'round';
    context.beginPath(); context.moveTo(from.x, from.y); context.lineTo(to.x, to.y); context.stroke();
    context.beginPath(); context.arc(to.x, to.y, radius, 0, Math.PI * 2); context.fill();
    context.restore();
  }

  async open(main, mask) {
    const image = await load(main.url);
    const scale = Math.min(1, MASK_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    this.canvas.width = Math.round(image.naturalWidth * scale);
    this.canvas.height = Math.round(image.naturalHeight * scale);
    const display = Math.min((innerWidth - 90) / image.naturalWidth, Math.min(650, innerHeight * 0.6) / image.naturalHeight);
    const stage = document.querySelector('#mask-stage');
    stage.style.width = `${Math.round(image.naturalWidth * display)}px`;
    stage.style.height = `${Math.round(image.naturalHeight * display)}px`;
    document.querySelector('#mask-source-image').src = main.url;
    if (mask) {
      const previous = await load(mask.url);
      this.context.imageSmoothingEnabled = false;
      this.context.drawImage(previous, 0, 0, this.canvas.width, this.canvas.height);
    }
    document.querySelector('#mask-error').textContent = '';
    this.dialog.showModal();
  }
}
