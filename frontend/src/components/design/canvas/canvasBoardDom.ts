import type { CanvasNote } from '@/api/designApi';
import type { CanvasEditor } from './canvasEditor';
import { EDITOR_STYLE, boardStem, el, frameDocument } from './canvasFrame';
import { canvasWheel } from './canvasView';

export interface Board {
  el: HTMLDivElement;
  label: HTMLDivElement;
  name: HTMLSpanElement;
  frame: HTMLIFrameElement;
  doc: Document | null;
  html: string;
}

const PLAY_ICON =
  '<svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true"><path d="M4.5 2.8v10.4L13 8z" fill="currentColor"/></svg>';
const NOTE_FILL: Record<string, string> = {
  yellow: '#fde68a',
  gray: '#d6d3d1',
  blue: '#bfdbfe',
  green: '#bbf7d0',
  pink: '#fbcfe8',
};

export function mountBoard(editor: CanvasEditor, name: string, html: string): Board {
  let b = editor.boards.get(name);
  if (!b) {
    const nameSpan = el('span');
    const go = el('button', {
      className: 'cv-go',
      title: 'Reproducir desde aquí',
      ariaLabel: `Reproducir desde ${boardStem(name)}`,
      innerHTML: PLAY_ICON,
    });
    go.addEventListener('pointerdown', (e) => e.stopPropagation());
    go.addEventListener('click', () => editor.player.playFrom(name));
    const label = el('div', { className: 'cv-label' }, nameSpan, go);
    const frame = el('iframe', { className: 'cv-surface', title: `Artboard ${boardStem(name)}` });
    frame.setAttribute('sandbox', 'allow-same-origin');
    const board = el('div', { className: 'cv-board' }, label, frame);
    b = { el: board, label, name: nameSpan, frame, doc: null, html };
    editor.world.append(board);
    editor.boards.set(name, b);
    wireBoard(editor, name, b);
  }
  b.html = html;
  b.doc = null;
  b.frame.srcdoc = frameDocument(html, EDITOR_STYLE);
  return b;
}

export function layoutBoardsAndNotes(editor: CanvasEditor): void {
  for (const [name, b] of editor.boards) {
    const f = editor.index.boards[name];
    if (!f) {
      b.el.remove();
      editor.boards.delete(name);
      continue;
    }
    Object.assign(b.el.style, { left: `${f.x}px`, top: `${f.y}px`, zIndex: String(editor.index.order.indexOf(name)) });
    Object.assign(b.frame.style, { width: `${f.w}px`, height: `${f.h}px` });
    b.name.textContent = f.title || boardStem(name);
  }
  editor.world.querySelectorAll('.cv-note').forEach((n) => n.remove());
  for (const [id, n] of Object.entries(editor.index.notes)) editor.world.append(noteElement(editor, id, n));
  editor.applyView();
}

function noteElement(editor: CanvasEditor, id: string, n: CanvasNote): HTMLDivElement {
  const title = n.kind === 'title1';
  const node = el('div', { className: `cv-note ${title ? 'cv-title1' : 'cv-sticky'}`, textContent: n.text });
  Object.assign(
    node.style,
    title
      ? { left: `${n.x}px`, top: `${n.y}px`, fontSize: '72px', fontWeight: '700', transform: `scale(${n.s || 1})` }
      : {
          left: `${n.x}px`,
          top: `${n.y}px`,
          width: `${n.w || 220}px`,
          fontSize: '14px',
          borderRadius: '2px',
          background: NOTE_FILL[n.fill || 'yellow'],
          transform: `scale(${n.s || 1})`,
        },
  );
  node.dataset.id = id;
  node.addEventListener('pointerdown', (e) => editor.drag(e, n, () => editor.select(null, null, id)));
  node.addEventListener('dblclick', () =>
    editor.type(node, () =>
      editor.change(() => {
        n.text = node.textContent ?? '';
      }),
    ),
  );
  return node;
}

function wireBoard(editor: CanvasEditor, name: string, b: Board): void {
  b.label.addEventListener('pointerdown', (e) => {
    const f = editor.index.boards[name];
    if (f) editor.drag(e, f, () => editor.select(null, name));
  });
  b.frame.addEventListener('load', () => {
    const doc = b.frame.contentDocument;
    if (!doc) return;
    b.doc = doc;
    doc.addEventListener('click', (e) => {
      e.preventDefault();
      const target = e.target as HTMLElement | null;
      const inside = target && target !== doc.body && target !== doc.documentElement ? target : null;
      if (editor.editing !== target) editor.select(inside, name);
    });
    doc.addEventListener('dblclick', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target || target === doc.body || target === doc.documentElement || target.tagName === 'IMG') return;
      editor.record(editor.historyEntry(name));
      editor.type(target, () => editor.touch());
    });
    doc.addEventListener('mouseover', (e) => {
      const target = e.target as Element | null;
      editor.activity.hover(target && target !== doc.body && target !== doc.documentElement ? target : null);
    });
    doc.documentElement.addEventListener('mouseleave', () => editor.activity.hover(null));
    doc.addEventListener('wheel', (e) => canvasWheel(editor, e, b.frame), { passive: false });
    doc.addEventListener('keydown', (e) => editor.onKey(e));
    doc.addEventListener('keyup', (e) => editor.onKeyUp(e));
    if (editor.selBoard === name) editor.props();
    editor.activity.apply(name);
  });
}
