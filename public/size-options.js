export const MIN_DIMENSION = 64;
export const MAX_DIMENSION = 8192;
export const SIZE_MODES = ['manual', 'original', 'ratio'];
const align = (value, multiple) => Math.max(MIN_DIMENSION, Math.min(MAX_DIMENSION, Math.round(value / multiple) * multiple));

export function imageSize(mode, original, requested, axis = 'width', multiple = 16) {
  const { width, height } = original || {};
  if (!(width > 0 && height > 0)) throw new Error('메인 이미지를 선택하면 원본 크기와 비율을 사용할 수 있습니다.');
  if (mode === 'original') {
    if (width > MAX_DIMENSION || height > MAX_DIMENSION) throw new Error('원본 크기가 8192px를 넘습니다. 원본 비율 유지 모드에서 크기를 줄여주세요.');
    return { width: align(width, multiple), height: align(height, multiple) };
  }
  if (mode !== 'ratio') throw new Error('크기 모드가 올바르지 않습니다.');
  const minimum = Math.max(MIN_DIMENSION / width, MIN_DIMENSION / height);
  const maximum = Math.min(MAX_DIMENSION / width, MAX_DIMENSION / height);
  if (minimum > maximum) throw new Error('현재 크기 범위에서 원본 비율을 유지할 수 없습니다. 직접 지정을 사용하세요.');
  const dimension = Number(requested[axis]);
  if (!Number.isFinite(dimension) || dimension <= 0) throw new Error('너비와 높이를 입력하세요.');
  const scale = Math.max(minimum, Math.min(maximum, dimension / original[axis]));
  return { width: align(width * scale, multiple), height: align(height * scale, multiple) };
}
