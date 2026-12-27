import type { PdfPageSize, StampDragMode, StampRect } from './types';
import { clampStampRect } from './utils';

export { clientPointToPdfPoint, rectToOverlayPercent } from '../../utils/pdfCoordinates';

export function computeDragRect(
  mode: StampDragMode,
  origin: StampRect,
  start: { x: number; y: number },
  point: { x: number; y: number },
  pageSize: PdfPageSize,
): StampRect {
  if (mode === 'move') {
    return clampStampRect(
      { ...origin, x: origin.x + (point.x - start.x), y: origin.y + (point.y - start.y) },
      pageSize,
    );
  }
  const aspect = origin.width / origin.height;
  const nextWidth = Math.max(24, point.x - origin.x);
  return clampStampRect({ ...origin, width: nextWidth, height: nextWidth / aspect }, pageSize);
}

export function computeDropRect(
  rect: StampRect,
  point: { x: number; y: number },
  pageSize: PdfPageSize,
): StampRect {
  const aspect = rect.width / rect.height;
  return clampStampRect(
    {
      ...rect,
      x: point.x - rect.width / 2,
      y: point.y - rect.height / 2,
      width: rect.width,
      height: rect.width / aspect,
    },
    pageSize,
  );
}
