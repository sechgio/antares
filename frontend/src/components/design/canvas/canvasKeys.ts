import { duplicateBoard } from './canvasActions';
import type { CanvasEditor } from './canvasEditor';
import { layerChildren } from './canvasLayers';

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

function nudge(ed: CanvasEditor, dx: number, dy: number): void {
  const pos = ed.selBoard ? ed.index.boards[ed.selBoard] : ed.selNote ? ed.index.notes[ed.selNote] : null;
  if (!pos) return;
  ed.change(() => {
    pos.x += dx;
    pos.y += dy;
  });
}

function enter(ed: CanvasEditor): void {
  const board = ed.selBoard;
  const root = ed.sel ?? (board ? ed.boards.get(board)?.doc?.body : null);
  if (!board || !root) return;
  const first = layerChildren(root)[0];
  if (first) ed.select(first as HTMLElement, board);
  else if (ed.sel) ed.editText();
}

function sibling(ed: CanvasEditor, step: number): void {
  const { sel, selBoard } = ed;
  const parent = sel?.parentElement;
  if (!sel || !parent || !selBoard) return;
  const peers = layerChildren(parent);
  const next = peers[(peers.indexOf(sel) + step + peers.length) % peers.length];
  if (next) ed.select(next as HTMLElement, selBoard);
}

function shortcut(ed: CanvasEditor, e: KeyboardEvent): (() => unknown) | null {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) return () => ed.redoLast();
  if (mod && key === 'z') return () => ed.undoLast();
  if (mod && (key === '=' || key === '+')) return () => ed.zoomBy(1.25);
  if (mod && key === '-') return () => ed.zoomBy(0.8);
  if (mod && key === '0') return () => ed.zoomTo(1);
  if (e.code === 'Space' && !mod) return () => ed.setSpacePan(true);
  const board = ed.sel ? null : ed.selBoard;
  if (mod && key === 'd' && board) return () => duplicateBoard(ed, board);
  if (e.shiftKey && e.code === 'Digit1') return () => ed.fit();
  if (e.shiftKey && e.code === 'Digit2' && ed.selBoard) return () => ed.fit([ed.selBoard ?? '']);
  if (e.key === 'Enter' && !mod && ed.selBoard) return () => enter(ed);
  if (e.key === 'Tab' && !mod && ed.sel) return () => sibling(ed, e.shiftKey ? -1 : 1);
  const arrow = ARROWS[e.key];
  const step = e.shiftKey ? 40 : 8;
  if (arrow && !mod && !ed.sel && (ed.selBoard || ed.selNote)) return () => nudge(ed, arrow[0] * step, arrow[1] * step);
  return null;
}

export function handleCanvasKey(ed: CanvasEditor, e: KeyboardEvent): void {
  if (ed.editing) {
    if (e.key === 'Escape') ed.editing.blur();
    return;
  }
  if (ed.player.active) return ed.player.onKey(e);
  const target = e.target as HTMLElement | null;
  if (target && (/INPUT|TEXTAREA|SELECT/.test(target.tagName) || target.isContentEditable)) return;
  if (e.key === 'Escape') {
    const parent = ed.sel?.parentElement;
    ed.select(parent && parent.tagName !== 'BODY' ? parent : null, parent ? ed.selBoard : null);
  } else if (e.key === 'Delete' || e.key === 'Backspace') ed.del();
  else {
    const run = shortcut(ed, e);
    if (!run) return;
    run();
  }
  e.preventDefault();
}
