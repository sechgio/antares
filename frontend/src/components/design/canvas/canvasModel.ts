import type { CanvasBoard, CanvasNote, DesignCanvas } from '@/api/designApi';

export const norm = (value: unknown) => JSON.stringify(value, null, 1);

export type BoardGeometry = Omit<CanvasBoard, 'html'>;

export interface CanvasIndex {
  title: string;
  boards: Record<string, BoardGeometry>;
  order: string[];
  notes: Record<string, CanvasNote>;
}

export function indexFromCanvas(canvas: DesignCanvas): CanvasIndex {
  const boards: Record<string, BoardGeometry> = {};
  for (const [name, { html: _html, ...geometry }] of Object.entries(canvas.boards)) boards[name] = geometry;
  return { title: canvas.title, boards, order: [...canvas.order], notes: structuredClone(canvas.notes) };
}

function mergeRecord<T>(
  base: Record<string, T>,
  local: Record<string, T>,
  server: Record<string, T>,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of new Set([...Object.keys(server), ...Object.keys(local)])) {
    const mine = norm(local[key]) !== norm(base[key]);
    const pick = mine ? local[key] : server[key];
    if (pick !== undefined) out[key] = pick;
  }
  return out;
}

const GEOMETRY = ['x', 'y', 'w', 'h', 'title'] as const;
const CONFLICT_GAP_Y = 120;

function copyName(taken: Record<string, unknown>, name: string): string {
  const stem = name.replace(/\.html$/, '').slice(0, 52);
  let n = 1;
  let copy = `${stem}-mio.html`;
  while (taken[copy]) copy = `${stem}-mio-${++n}.html`;
  return copy;
}

// Geometry and html merge independently. When both sides rewrote the same
// board's html, the server's stays in place and the local edit is kept as a
// copy below it, and a deletion never discards html the other side rewrote,
// so neither side's work is dropped.
function mergeBoards(
  base: Record<string, CanvasBoard>,
  local: Record<string, CanvasBoard>,
  server: Record<string, CanvasBoard>,
) {
  const out: Record<string, CanvasBoard> = {};
  const copies: Array<[string, string]> = [];
  for (const key of new Set([...Object.keys(server), ...Object.keys(local)])) {
    const b = base[key];
    const l = local[key];
    const s = server[key];
    if (!l || !s) {
      const kept = (l ?? s) as CanvasBoard;
      if (!b || kept.html !== b.html) out[key] = kept;
      continue;
    }
    const merged: CanvasBoard = { ...s };
    for (const field of GEOMETRY) if (l[field] !== b?.[field]) Object.assign(merged, { [field]: l[field] });
    const localHtml = l.html !== b?.html;
    const serverHtml = s.html !== b?.html;
    if (localHtml && !serverHtml) merged.html = l.html;
    out[key] = merged;
    if (localHtml && serverHtml && l.html !== s.html) {
      const copy = copyName({ ...server, ...local, ...out }, key);
      out[copy] = {
        ...merged,
        y: merged.y + merged.h + CONFLICT_GAP_Y,
        title: `${merged.title || key.replace(/\.html$/, '')} (mi edición)`,
        html: l.html,
      };
      copies.push([key, copy]);
    }
  }
  return { boards: out, copies };
}

export function mergeCanvas(base: DesignCanvas, local: DesignCanvas, server: DesignCanvas): DesignCanvas {
  const { boards, copies } = mergeBoards(base.boards, local.boards, server.boards);
  const order = [...server.order, ...local.order].filter((name, i, all) => boards[name] && all.indexOf(name) === i);
  for (const [original, copy] of copies) order.splice(order.indexOf(original) + 1, 0, copy);
  return {
    ...server,
    title: local.title !== base.title ? local.title : server.title,
    boards,
    order,
    notes: mergeRecord(base.notes, local.notes, server.notes),
  };
}

export function freshName(index: CanvasIndex, stem: string): string {
  let n = 1;
  let name = `${stem}.html`;
  while (index.boards[name]) name = `${stem}-${++n}.html`;
  return name;
}
