import { boardStem } from './canvasFrame';
import type { CanvasEditor } from './canvasEditor';
import { freshName } from './canvasModel';

export function duplicateBoard(ed: CanvasEditor, name: string): string | null {
  const source = ed.index.boards[name];
  if (!source) return null;
  const copy = freshName(ed.index, `${boardStem(name)}-copia`);
  const right = Math.max(0, ...Object.values(ed.index.boards).map((f) => f.x + f.w + 80));
  const html = ed.serialize(name);
  ed.change(() => {
    ed.index.boards[copy] = { ...source, x: right, ...(source.title ? { title: `${source.title} (copia)` } : {}) };
    ed.index.order.splice(ed.index.order.indexOf(name) + 1, 0, copy);
    ed.mount(copy, html);
  });
  ed.select(null, copy);
  ed.fit([copy]);
  return copy;
}

export function replaceBoardHtml(ed: CanvasEditor, name: string, html: string): void {
  if (!ed.index.boards[name] || ed.serialize(name) === html) return;
  ed.change(() => {
    ed.mount(name, html);
  }, name);
}
