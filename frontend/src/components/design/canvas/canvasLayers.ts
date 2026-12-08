import { el } from './canvasFrame';
import type { CanvasEditor } from './canvasEditor';

const MAX_ROWS = 300;
const SKIP = new Set(['STYLE', 'SCRIPT', 'LINK', 'META', 'BR', 'WBR', 'TITLE', 'BASE']);
const SVG_NS = 'http://www.w3.org/2000/svg';

export type Kind = 'text' | 'link' | 'image' | 'svg' | 'container';
export const KIND_LABEL: Record<Kind, string> = {
  text: 'Texto',
  link: 'Enlace',
  image: 'Imagen',
  svg: 'Gráfico',
  container: 'Contenedor',
};

export function kindOf(node: Element): Kind {
  if (node.namespaceURI === SVG_NS) return 'svg';
  const tag = node.tagName;
  if (tag === 'IMG') return 'image';
  if (tag === 'A') return 'link';
  return node.children.length === 0 && (node.textContent ?? '').trim() ? 'text' : 'container';
}

export function readableName(node: Element, kind: Kind): string {
  const text = (node.getAttribute('aria-label') || node.getAttribute('alt') || node.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text) return text.length > 40 ? `${text.slice(0, 38)}…` : text;
  return KIND_LABEL[kind];
}

/** Elements of a board that the layers panel and the selection keys walk; an inline SVG is one layer. */
export function layerChildren(node: Element): Element[] {
  if (node.namespaceURI === SVG_NS && node.tagName.toLowerCase() === 'svg') return [];
  return [...node.children].filter((child) => !SKIP.has(child.tagName.toUpperCase()));
}

export function layerName(node: Element): string {
  return node.getAttribute('data-name') || readableName(node, kindOf(node));
}

interface Tree {
  ed: CanvasEditor;
  board: string;
  rows: HTMLElement[];
  hidden: number;
}

function isOpen(ed: CanvasEditor, node: Element, depth: number): boolean {
  if (ed.layersClosed.has(node)) return false;
  return depth === 0 || ed.layersOpened.has(node) || Boolean(ed.sel && node !== ed.sel && node.contains(ed.sel));
}

function toggle(ed: CanvasEditor, node: Element, open: boolean): void {
  if (open) {
    ed.layersClosed.add(node);
    ed.layersOpened.delete(node);
  } else {
    ed.layersOpened.add(node);
    ed.layersClosed.delete(node);
  }
  ed.props();
}

function rename(ed: CanvasEditor, board: string, node: Element, label: HTMLElement): void {
  const input = el('input', {
    className: 'cv-layer-input',
    value: node.getAttribute('data-name') ?? '',
    placeholder: layerName(node),
    ariaLabel: 'Nombre de la capa',
  });
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (!save || value === (node.getAttribute('data-name') ?? '')) return ed.props();
    ed.change(() => {
      if (value) node.setAttribute('data-name', value);
      else node.removeAttribute('data-name');
    }, board);
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  label.replaceWith(input);
  input.focus();
  input.select();
}

function row(tree: Tree, node: Element, depth: number): void {
  const { ed, board } = tree;
  const kids = layerChildren(node);
  const open = kids.length > 0 && isOpen(ed, node, depth);
  const label = el('span', { className: 'cv-layer-name', textContent: layerName(node) });
  const chevron = kids.length
    ? el('button', {
        type: 'button',
        className: 'cv-layer-toggle',
        textContent: open ? '▾' : '▸',
        ariaLabel: open ? 'Contraer capa' : 'Expandir capa',
        onclick: (e: Event) => {
          e.stopPropagation();
          toggle(ed, node, open);
        },
      })
    : el('span', { className: 'cv-layer-toggle' });
  const item = el(
    'div',
    { className: 'cv-layer', role: 'treeitem', title: 'Doble clic para renombrar' },
    chevron,
    label,
    el('span', { className: 'cv-layer-tag', textContent: node.tagName.toLowerCase() }),
  );
  item.style.paddingLeft = `${4 + depth * 12}px`;
  item.setAttribute('aria-level', String(depth + 1));
  item.setAttribute('aria-selected', String(node === ed.sel));
  if (kids.length) item.setAttribute('aria-expanded', String(open));
  ed.activity.bindRow(node, item);
  item.addEventListener('click', () => ed.select(node as HTMLElement, board));
  item.addEventListener('dblclick', () => rename(ed, board, node, label));
  item.addEventListener('mouseenter', () => ed.activity.hover(node));
  item.addEventListener('mouseleave', () => ed.activity.hover(null));
  tree.rows.push(item);
  if (!open) return;
  for (const kid of kids) {
    if (tree.rows.length >= MAX_ROWS) {
      tree.hidden += 1;
      continue;
    }
    row(tree, kid, depth + 1);
  }
}

export function layersSection(ed: CanvasEditor, board: string): HTMLElement | null {
  const body = ed.boards.get(board)?.doc?.body;
  if (!body) return null;
  const tree: Tree = { ed, board, rows: [], hidden: 0 };
  for (const node of layerChildren(body)) {
    if (tree.rows.length >= MAX_ROWS) tree.hidden += 1;
    else row(tree, node, 0);
  }
  const list = el('div', { className: 'cv-layers', role: 'tree', ariaLabel: 'Capas del artboard' }, ...tree.rows);
  if (!tree.rows.length) list.append(el('p', { className: 'cv-hint', textContent: 'Este artboard está vacío.' }));
  if (tree.hidden)
    list.append(
      el('p', { className: 'cv-hint', textContent: `… y ${tree.hidden} capas más; contrae alguna para verlas.` }),
    );
  const details = el(
    'details',
    { className: 'cv-sec cv-layers-sec', open: ed.layersPanelOpen },
    el('summary', { textContent: 'Capas' }),
    list,
  );
  details.addEventListener('toggle', () => {
    ed.layersPanelOpen = details.open;
  });
  return details;
}
