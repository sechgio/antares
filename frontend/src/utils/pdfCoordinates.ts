export interface PdfPageSize {
  width: number;
  height: number;
}

export interface PdfRect extends PdfPageSize {
  x: number;
  y: number;
}

interface ClientBounds extends PdfPageSize {
  left: number;
  top: number;
}

export function clientPointToPdfPoint(
  clientX: number,
  clientY: number,
  bounds: ClientBounds | null,
  pageSize: PdfPageSize,
): { x: number; y: number } {
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return { x: 0, y: 0 };
  return {
    x: ((clientX - bounds.left) / bounds.width) * pageSize.width,
    y: ((clientY - bounds.top) / bounds.height) * pageSize.height,
  };
}

export function rectToOverlayPercent(
  rect: PdfRect,
  pageSize: PdfPageSize,
): { left: string; top: string; width: string; height: string } {
  return {
    left: `${(rect.x / pageSize.width) * 100}%`,
    top: `${(rect.y / pageSize.height) * 100}%`,
    width: `${(rect.width / pageSize.width) * 100}%`,
    height: `${(rect.height / pageSize.height) * 100}%`,
  };
}
