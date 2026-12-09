import type { CanvasEditor } from './canvasEditor';

const LINE_PX = 16;
const MAX_ZOOM_DELTA = 50;

function wheelDelta(e: WheelEvent, page: number): [number, number] {
  const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? page : 1;
  return [e.deltaX * unit, e.deltaY * unit];
}

export function canvasWheel(ed: CanvasEditor, e: WheelEvent, frame?: HTMLIFrameElement): void {
  e.preventDefault();
  const v = ed.view.getBoundingClientRect();
  let x = e.clientX;
  let y = e.clientY;
  if (frame) {
    const f = frame.getBoundingClientRect();
    x = f.left + e.clientX * ed.zoom;
    y = f.top + e.clientY * ed.zoom;
  }
  const [dx, dy] = wheelDelta(e, v.height);
  if (e.ctrlKey || e.metaKey) {
    const d = Math.max(-MAX_ZOOM_DELTA, Math.min(MAX_ZOOM_DELTA, dy));
    ed.zoomBy(Math.exp(-d * 0.004), x - v.left, y - v.top);
  } else {
    ed.px -= e.shiftKey && !dx ? dy : dx;
    ed.py -= e.shiftKey && !dx ? 0 : dy;
    ed.applyView();
  }
}

/** Follows one pointer until release, even across iframes: captures it and turns off iframe hit-testing meanwhile. */
export function trackPointer(
  ed: CanvasEditor,
  e: PointerEvent,
  move: (m: PointerEvent) => void,
  end: (cancelled: boolean) => void,
): void {
  const target = ed.view;
  try {
    target.setPointerCapture(e.pointerId);
  } catch {
    /* pointer already gone */
  }
  ed.view.classList.add('cv-tracking');
  const onMove = (m: PointerEvent) => {
    if (m.pointerId === e.pointerId) move(m);
  };
  const finish = (m: PointerEvent) => {
    if (m.pointerId !== e.pointerId) return;
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', finish);
    target.removeEventListener('pointercancel', finish);
    target.removeEventListener('lostpointercapture', finish);
    ed.view.classList.remove('cv-tracking');
    end(m.type !== 'pointerup');
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', finish);
  target.addEventListener('pointercancel', finish);
  target.addEventListener('lostpointercapture', finish);
}

function visible(root: HTMLElement): boolean {
  return root.isConnected && root.offsetParent !== null && getComputedStyle(root).visibility !== 'hidden';
}

export function wireCanvasView(ed: CanvasEditor): void {
  const view = ed.view;
  view.addEventListener('wheel', (e) => canvasWheel(ed, e), { passive: false });
  view.addEventListener('pointerdown', (e) => {
    const background = e.target === view || e.target === ed.world;
    const pan = e.button === 1 || (e.button === 0 && (background || ed.spacePan));
    if (!pan) return;
    e.preventDefault();
    const x0 = e.clientX - ed.px;
    const y0 = e.clientY - ed.py;
    let moved = false;
    trackPointer(
      ed,
      e,
      (m) => {
        moved ||= Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) >= 4;
        ed.px = m.clientX - x0;
        ed.py = m.clientY - y0;
        ed.applyView();
      },
      () => {
        if (!moved && background && e.button === 0 && !ed.spacePan) ed.select(null);
      },
    );
  });
  const key = (e: KeyboardEvent) => {
    if (ed.player.active || visible(ed.root)) ed.onKey(e);
  };
  const keyUp = (e: KeyboardEvent) => ed.onKeyUp(e);
  const blur = () => ed.setSpacePan(false);
  addEventListener('keydown', key);
  addEventListener('keyup', keyUp);
  addEventListener('blur', blur);
  ed.cleanups.push(() => {
    removeEventListener('keydown', key);
    removeEventListener('keyup', keyUp);
    removeEventListener('blur', blur);
  });
}

export function fitCanvasView(editor: CanvasEditor, names: string[]): void {
  const fs: Array<{ x: number; y: number; w: number; h: number }> = names
    .map((n) => editor.index.boards[n])
    .filter(Boolean);
  if (names === editor.index.order) {
    for (const n of Object.values(editor.index.notes)) {
      fs.push({
        x: n.x,
        y: n.y,
        w: (n.kind ? n.text.length * 40 : n.w || 220) * (n.s || 1),
        h: (n.kind ? 72 : 120) * (n.s || 1),
      });
    }
  }
  if (!fs.length) return editor.layout();
  const x0 = Math.min(...fs.map((f) => f.x));
  const y0 = Math.min(...fs.map((f) => f.y)) - 30;
  const x1 = Math.max(...fs.map((f) => f.x + f.w));
  const y1 = Math.max(...fs.map((f) => f.y + f.h));
  const width = editor.view.clientWidth || 800;
  const height = editor.view.clientHeight || 600;
  editor.zoom = Math.min(1, (width - 80) / (x1 - x0), (height - 80) / (y1 - y0));
  editor.px = (width - (x1 - x0) * editor.zoom) / 2 - x0 * editor.zoom;
  editor.py = (height - (y1 - y0) * editor.zoom) / 2 - y0 * editor.zoom;
  editor.layout();
}
