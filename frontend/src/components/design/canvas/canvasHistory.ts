import type { CanvasEditor } from './canvasEditor';
import { BLANK_BOARD } from './canvasFrame';
import type { CanvasIndex } from './canvasModel';

export interface UndoEntry {
  index: string;
  name?: string;
  html?: string;
}

export function stepHistory(ed: CanvasEditor, from: UndoEntry[], to: UndoEntry[]): void {
  const entry = from.pop();
  if (!entry) return;
  to.push(ed.historyEntry(entry.name));
  ed.index = JSON.parse(entry.index) as CanvasIndex;
  for (const name of ed.index.order)
    if (!ed.boards.has(name)) ed.mount(name, name === entry.name && entry.html ? entry.html : BLANK_BOARD);
  if (entry.name && entry.html !== undefined && ed.boards.has(entry.name)) ed.mount(entry.name, entry.html);
  ed.select(null);
  ed.touch();
}
