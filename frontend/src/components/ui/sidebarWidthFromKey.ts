import type { KeyboardEvent } from 'react';

export function sidebarWidthFromKey(event: KeyboardEvent, width: number, min: number, max: number) {
  const widths: Record<string, number> = { ArrowLeft: width - 10, ArrowRight: width + 10, Home: min, End: max };
  const next = widths[event.key];
  if (typeof next !== 'number') return;
  event.preventDefault();
  event.stopPropagation();
  return Math.max(min, Math.min(next, max));
}
