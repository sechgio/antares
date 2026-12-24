import { useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';

export const maxZoom = 400;

function alignPage(view: HTMLDivElement, page: number) {
  view.scrollTop = ((page - 1) * view.scrollHeight) / view.childElementCount;
  view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2;
}

function scaleAt(view: HTMLDivElement, percent: number, point?: MouseEvent) {
  const bounds = view.getBoundingClientRect();
  const x = point?.clientX ?? bounds.left + view.clientWidth / 2;
  const y = point?.clientY ?? bounds.top + view.clientHeight / 2;
  const position = (view.scrollTop + y - bounds.top) / view.scrollHeight;
  const index = Math.max(0, Math.min(view.childElementCount - 1, Math.floor(position * view.childElementCount)));
  const image = view.children[index]?.firstElementChild;
  const before = image?.getBoundingClientRect();
  view.style.setProperty('--ot-scale', String(percent / 100));
  if (!image || !before?.width || !before.height) return;
  const after = image.getBoundingClientRect();
  const fractionX = x < before.left || x > before.right ? 0.5 : (x - before.left) / before.width;
  view.scrollLeft += after.left - before.left + fractionX * (after.width - before.width);
  view.scrollTop += after.top - before.top + ((y - before.top) / before.height) * (after.height - before.height);
}

export function useDocumentView(expanded: boolean, pages?: string[]) {
  const viewport = useRef<HTMLDivElement>(null);
  const currentPage = useRef(1);
  const [selected, select] = useState(1);
  const [percent, setPercent] = useState(100);
  const scale = useRef(100);
  const position = useRef<{ count: number; x: number; y: number } | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);

  function choose(page: number) {
    position.current = null;
    currentPage.current = page;
    select(page);
    if (viewport.current) alignPage(viewport.current, page);
  }

  function resize(value: number, point?: MouseEvent) {
    const view = viewport.current;
    if (!view) return;
    const next = Math.min(maxZoom, Math.max(100, Math.round(value)));
    scale.current = next;
    setPercent(next);
    scaleAt(view, next, point);
    if (next === 100) choose(currentPage.current);
  }

  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || !pages) return;
    view.style.setProperty('--ot-scale', String(scale.current / 100));
    const align = () => {
      const center = position.current;
      if (!center || center.count !== view.childElementCount) return alignPage(view, currentPage.current);
      view.scrollLeft = center.x * (view.scrollWidth - view.clientWidth);
      view.scrollTop = center.y * view.scrollHeight - view.clientHeight / 2;
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(view, { box: 'border-box' });
    function wheel(event: WheelEvent) {
      if ((!expanded && !event.ctrlKey) || !event.deltaY || !view) return;
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 100 : 1);
      if (event.shiftKey) {
        view.scrollTop += delta;
        return;
      }
      const step = Math.sign(delta) * Math.max(1, Math.min(20, Math.round(Math.abs(delta) / 6)));
      if (step > 0 && scale.current === 100) return;
      resize(scale.current - step, event);
    }
    view.addEventListener('wheel', wheel, { passive: false });
    return () => {
      observer.disconnect();
      view.removeEventListener('wheel', wheel);
      delete view.dataset.dragging;
      drag.current = null;
    };
  }, [expanded, pages]);

  const gestures = {
    ref: viewport,
    onScroll() {
      const view = viewport.current;
      if (!view?.scrollHeight) return;
      const y = (view.scrollTop + view.clientHeight / 2) / view.scrollHeight;
      const range = view.scrollWidth - view.clientWidth;
      position.current =
        scale.current > 100 ? { count: view.childElementCount, x: range ? view.scrollLeft / range : 0.5, y } : null;
      if (pages?.length !== 3) return;
      const next = Math.floor(y * 3) + 1;
      currentPage.current = Math.min(3, Math.max(1, next));
      select(currentPage.current);
    },
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (event.button !== 0 && event.button !== 1) return;
      const view = event.currentTarget;
      if (event.target === view || drag.current) return;
      event.preventDefault();
      view.focus({ preventScroll: true });
      view.setPointerCapture(event.pointerId);
      view.dataset.dragging = 'true';
      drag.current = { id: event.pointerId, x: event.clientX + view.scrollLeft, y: event.clientY + view.scrollTop };
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      event.currentTarget.scrollLeft = start.x - event.clientX;
      event.currentTarget.scrollTop = start.y - event.clientY;
    },
    onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
      if (drag.current?.id !== event.pointerId) return;
      drag.current = null;
      delete event.currentTarget.dataset.dragging;
    },
  };
  return { selected, choose, percent, resize, gestures };
}
