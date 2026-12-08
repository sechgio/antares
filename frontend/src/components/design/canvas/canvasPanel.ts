import type { CanvasNoteFill } from '@/api/designApi';
import { duplicateBoard } from './canvasActions';
import { el } from './canvasFrame';
import type { CanvasEditor } from './canvasEditor';
import { KIND_LABEL, type Kind, kindOf, layerName, layersSection, readableName } from './canvasLayers';
import {
  actionButton,
  alignRow,
  colorRow,
  iconButton,
  lengthRow,
  pair,
  quadRow,
  row,
  section,
  selectRow,
  styleSelect,
  textInput,
  type StyleCtx,
} from './canvasInspector';

const FILLS: readonly CanvasNoteFill[] = ['yellow', 'gray', 'blue', 'green', 'pink'];
const FILL_LABELS: Record<CanvasNoteFill, string> = {
  yellow: 'Amarillo',
  gray: 'Gris',
  blue: 'Azul',
  green: 'Verde',
  pink: 'Rosa',
};
const FILL_HEX: Record<CanvasNoteFill, string> = {
  yellow: '#fde68a',
  gray: '#d6d3d1',
  blue: '#bfdbfe',
  green: '#bbf7d0',
  pink: '#fbcfe8',
};
const MAX_IMAGE_BYTES = 8_000_000;
const FONTS = [
  ['Inter, system-ui, sans-serif', 'Inter'],
  ['system-ui, sans-serif', 'Sistema'],
  ['"Helvetica Neue", Arial, sans-serif', 'Helvetica'],
  ['Georgia, serif', 'Georgia'],
  ['"Times New Roman", Times, serif', 'Times'],
  ['ui-monospace, SFMono-Regular, Consolas, monospace', 'Monoespaciada'],
] as const;
const WEIGHTS = [
  ['300', 'Ligera'],
  ['400', 'Normal'],
  ['500', 'Media'],
  ['600', 'Seminegrita'],
  ['700', 'Negrita'],
  ['800', 'Extranegrita'],
] as const;
const BORDER_STYLES = [
  ['solid', 'Continuo'],
  ['dashed', 'Discontinuo'],
  ['dotted', 'Punteado'],
  ['none', 'Ninguno'],
] as const;
const DIRECTIONS = [
  ['row', 'Fila'],
  ['column', 'Columna'],
  ['row-reverse', 'Fila inversa'],
  ['column-reverse', 'Columna inversa'],
] as const;
const JUSTIFY = [
  ['flex-start', 'Inicio'],
  ['center', 'Centro'],
  ['flex-end', 'Final'],
  ['space-between', 'Repartido'],
  ['space-around', 'Alrededor'],
] as const;
const ITEMS = [
  ['stretch', 'Estirar'],
  ['flex-start', 'Inicio'],
  ['center', 'Centro'],
  ['flex-end', 'Final'],
  ['baseline', 'Línea base'],
] as const;
const INSERTS: ReadonlyArray<[string, string]> = [
  ['Texto', '<p style="margin: 0">Texto</p>'],
  ['Caja', '<div style="padding: 16px; border-radius: 8px; background: #eeeeee">Caja</div>'],
  ['Enlace', '<a href="" style="color: inherit">Enlace</a>'],
  ['Imagen', '<img src="" alt="" style="max-width: 100%">'],
];

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_IMAGE_BYTES) return reject(new Error('La imagen supera 8 MB'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('No se pudo leer la imagen'));
    reader.readAsDataURL(file);
  });
}

const header = (title: string, subtitle: string, ...actions: Node[]) =>
  el(
    'header',
    { className: 'cv-insp-head' },
    el(
      'div',
      { className: 'cv-insp-title' },
      el('strong', { textContent: title, title }),
      el('span', { textContent: subtitle }),
    ),
    actions.length ? el('div', { className: 'cv-insp-actions' }, ...actions) : null,
  );

function crumbs(ed: CanvasEditor, sel: HTMLElement, board: string) {
  const chain: HTMLElement[] = [];
  for (
    let node: HTMLElement | null = sel;
    node && node.tagName !== 'BODY' && node.tagName !== 'HTML';
    node = node.parentElement
  )
    chain.unshift(node);
  const shown = chain.slice(-4);
  return el(
    'nav',
    { className: 'cv-crumbs', ariaLabel: 'Jerarquía del elemento' },
    chain.length > shown.length && el('span', { textContent: '…' }),
    shown.map((node) => {
      const item = el('button', {
        type: 'button',
        textContent: node.tagName.toLowerCase(),
        title: readableName(node, kindOf(node)),
        onclick: () => ed.select(node, board),
      });
      if (node === sel) item.setAttribute('aria-current', 'true');
      return item;
    }),
  );
}

function copyWithoutIds(node: HTMLElement): Node {
  const copy = node.cloneNode(true) as HTMLElement;
  for (const item of [copy, ...copy.querySelectorAll('[data-id]')]) item.removeAttribute('data-id');
  return copy;
}

function numberRow(label: string, value: number, set: (value: number) => void, step = 10) {
  const input = el('input', {
    value: String(value),
    inputMode: 'numeric',
    ariaLabel: label,
    onchange: (e: Event) => set(Number((e.target as HTMLInputElement).value)),
  });
  return row(
    label,
    el('button', {
      type: 'button',
      className: 'cv-step',
      textContent: '−',
      ariaLabel: `Reducir ${label}`,
      onclick: () => set(value - step),
    }),
    input,
    el('button', {
      type: 'button',
      className: 'cv-step',
      textContent: '+',
      ariaLabel: `Aumentar ${label}`,
      onclick: () => set(value + step),
    }),
  );
}

function contentSection(ed: CanvasEditor, sel: HTMLElement, kind: Kind, edit: (fn: () => void) => void) {
  if (kind === 'image') {
    const src = sel.getAttribute('src') ?? '';
    const file = el('input', {
      type: 'file',
      accept: 'image/*',
      hidden: true,
      onchange: (e: Event) => {
        const picked = (e.target as HTMLInputElement).files?.[0];
        if (picked)
          void readImage(picked).then(
            (data) => edit(() => sel.setAttribute('src', data)),
            (err: Error) => ed.status(err.message),
          );
      },
    });
    return section(
      'Contenido',
      row(
        'Origen',
        textInput(
          src.startsWith('data:') ? '' : src,
          (v) => edit(() => sel.setAttribute('src', v)),
          src.startsWith('data:') ? 'Imagen subida' : 'https://…',
          'Origen de la imagen',
        ),
      ),
      row(
        'Descripción',
        textInput(
          sel.getAttribute('alt') ?? '',
          (v) => edit(() => sel.setAttribute('alt', v)),
          'Texto alternativo',
          'Descripción',
        ),
      ),
      file,
      actionButton('Subir imagen…', () => file.click()),
    );
  }
  if (kind === 'svg') return null;
  const leaf = sel.children.length === 0;
  return section(
    'Contenido',
    leaf &&
      el(
        'label',
        { className: 'cv-text' },
        el('span', { textContent: 'Texto' }),
        el('textarea', {
          value: sel.textContent ?? '',
          rows: 3,
          ariaLabel: 'Texto',
          onchange: (e: Event) =>
            edit(() => {
              sel.textContent = (e.target as HTMLTextAreaElement).value;
            }),
        }),
      ),
    !leaf && el('p', { className: 'cv-hint', textContent: 'Doble clic sobre el texto del lienzo para reescribirlo.' }),
    kind === 'link' &&
      selectRow(
        'Enlaza a',
        ed.index.order.map((o) => [o, o] as const),
        sel.getAttribute('href') || '',
        (v) => edit(() => sel.setAttribute('href', v)),
        'Sin enlace',
      ),
  );
}

function elementSections(ed: CanvasEditor, sel: HTMLElement, board: string) {
  const f = ed.index.boards[board];
  const edit = (fn: () => void) => ed.change(fn, board);
  const kind = kindOf(sel);
  const ctx: StyleCtx = {
    style: sel.style,
    computed: sel.ownerDocument.defaultView?.getComputedStyle(sel) ?? null,
    edit,
  };
  const display = ctx.computed?.display ?? '';
  const textual = kind !== 'image' && kind !== 'svg';
  const head = header(
    layerName(sel),
    `${KIND_LABEL[kind]} · ${f?.title || board}`,
    iconButton(
      'up',
      'Mover antes',
      () => edit(() => sel.previousElementSibling?.before(sel)),
      !sel.previousElementSibling,
    ),
    iconButton('down', 'Mover después', () => edit(() => sel.nextElementSibling?.after(sel)), !sel.nextElementSibling),
    iconButton('copy', 'Duplicar elemento', () => edit(() => sel.after(copyWithoutIds(sel)))),
    iconButton('trash', 'Eliminar elemento', () => ed.del()),
  );
  head.append(crumbs(ed, sel, board));
  return [
    head,
    layersSection(ed, board),
    contentSection(ed, sel, kind, edit),
    textual &&
      section(
        'Tipografía',
        styleSelect(ctx, 'Fuente', 'font-family', FONTS),
        pair(lengthRow(ctx, 'Tamaño', 'font-size'), styleSelect(ctx, 'Peso', 'font-weight', WEIGHTS)),
        pair(
          lengthRow(ctx, 'Interlineado', 'line-height', 0.1, false),
          lengthRow(ctx, 'Tracking', 'letter-spacing', 0.5),
        ),
        alignRow(ctx),
        colorRow(ctx, 'Color', 'color'),
      ),
    kind === 'svg'
      ? section(
          'Apariencia',
          colorRow(ctx, 'Relleno', 'fill'),
          colorRow(ctx, 'Trazo', 'stroke'),
          lengthRow(ctx, 'Opacidad', 'opacity', 0.1, false),
        )
      : section(
          'Apariencia',
          colorRow(ctx, 'Fondo', 'background-color'),
          pair(lengthRow(ctx, 'Radio', 'border-radius'), lengthRow(ctx, 'Opacidad', 'opacity', 0.1, false)),
          colorRow(ctx, 'Borde', 'border-color'),
          pair(lengthRow(ctx, 'Grosor', 'border-width'), styleSelect(ctx, 'Trazo', 'border-style', BORDER_STYLES)),
        ),
    kind !== 'svg' &&
      section(
        'Tamaño y espaciado',
        pair(lengthRow(ctx, 'Ancho', 'width'), lengthRow(ctx, 'Alto', 'height')),
        quadRow(ctx, 'Relleno', 'padding'),
        quadRow(ctx, 'Margen', 'margin'),
      ),
    /flex|grid/.test(display) &&
      section(
        'Distribución',
        pair(styleSelect(ctx, 'Dirección', 'flex-direction', DIRECTIONS), lengthRow(ctx, 'Separación', 'gap')),
        pair(
          styleSelect(ctx, 'Reparto', 'justify-content', JUSTIFY),
          styleSelect(ctx, 'Alinear', 'align-items', ITEMS),
        ),
      ),
    el(
      'details',
      { className: 'cv-sec cv-advanced' },
      el('summary', { textContent: 'CSS en línea' }),
      el('textarea', {
        value: sel.getAttribute('style') || '',
        rows: 4,
        ariaLabel: 'CSS en línea',
        spellcheck: false,
        onchange: (e: Event) => edit(() => sel.setAttribute('style', (e.target as HTMLTextAreaElement).value)),
      }),
    ),
  ];
}

function askSection(ed: CanvasEditor) {
  const box = el('textarea', {
    rows: 3,
    placeholder: 'Pide un cambio para este elemento…',
    ariaLabel: 'Pedir al agente',
  });
  const send = actionButton(
    'Pedir al agente',
    () => {
      const text = box.value.trim();
      if (!text) return;
      send.disabled = true;
      ed.askAgent(text)
        .then(
          () => {
            box.value = '';
            ed.status('Enviado al chat del agente');
          },
          (err: Error) => ed.status(`No se pudo enviar: ${err.message}`),
        )
        .finally(() => {
          send.disabled = false;
        });
    },
    'cv-btn cv-primary',
  );
  return section('Agente', el('div', { className: 'cv-ask' }, box, send));
}

function boardSections(ed: CanvasEditor, board: string) {
  const f = ed.index.boards[board];
  const size = (key: 'w' | 'h') => (v: number) =>
    ed.change(() => {
      f[key] = Math.max(40, Math.round(v) || f[key]);
    });
  return [
    header(
      f.title || board,
      `Artboard · ${board}`,
      iconButton('copy', 'Duplicar artboard', () => duplicateBoard(ed, board)),
      iconButton('trash', 'Eliminar artboard', () => ed.del()),
    ),
    layersSection(ed, board),
    section(
      'Artboard',
      row(
        'Título',
        textInput(
          f.title ?? '',
          (v) =>
            ed.change(() => {
              f.title = v;
            }),
          board,
          'Título',
        ),
      ),
      pair(numberRow('Ancho', f.w, size('w')), numberRow('Alto', f.h, size('h'))),
    ),
    el(
      'div',
      { className: 'cv-actions' },
      actionButton('Mostrar', () => ed.fit([board])),
      actionButton('Reproducir', () => ed.player.playFrom(board)),
    ),
  ];
}

function noteSections(ed: CanvasEditor, id: string) {
  const n = ed.index.notes[id];
  return [
    header(
      'Nota',
      n.kind ? 'Título de fila' : 'Post-it',
      iconButton('trash', 'Eliminar nota', () => ed.del()),
    ),
    section(
      'Nota',
      selectRow(
        'Tipo',
        [['title1', 'Título de fila']],
        n.kind || '',
        (v) =>
          ed.change(() => {
            if (v) n.kind = 'title1';
            else delete n.kind;
          }),
        'Post-it',
      ),
      !n.kind &&
        el(
          'div',
          { className: 'cv-prop cv-prop-seg' },
          el('span', { className: 'cv-prop-label', textContent: 'Color' }),
          el(
            'span',
            { className: 'cv-fills' },
            FILLS.map((c) => {
              const chip = el('button', {
                type: 'button',
                className: 'cv-fill',
                title: FILL_LABELS[c],
                ariaLabel: FILL_LABELS[c],
                onclick: () =>
                  ed.change(() => {
                    n.fill = c;
                  }),
              });
              chip.style.background = FILL_HEX[c];
              chip.setAttribute('aria-pressed', String((n.fill || 'yellow') === c));
              return chip;
            }),
          ),
        ),
      numberRow(
        'Escala',
        n.s || 1,
        (v) =>
          ed.change(() => {
            n.s = Math.min(40, Math.max(0.5, Math.round(v * 10) / 10 || 1));
          }),
        0.5,
      ),
      el('p', { className: 'cv-hint', textContent: 'Doble clic en la nota para editar su texto.' }),
    ),
  ];
}

export function renderPanel(ed: CanvasEditor): void {
  const { sel, selBoard, selNote } = ed;
  const kids: unknown[] = [];
  if (sel && selBoard) kids.push(elementSections(ed, sel, selBoard), ed.canAsk && askSection(ed));
  else if (selBoard && ed.index.boards[selBoard]) kids.push(boardSections(ed, selBoard));
  else if (selNote && ed.index.notes[selNote]) kids.push(noteSections(ed, selNote));
  else {
    kids.push(
      header(ed.index.title || 'Lienzo', `${ed.index.order.length} artboards`),
      section(
        'Lienzo',
        row(
          'Título',
          textInput(
            ed.index.title,
            (v) =>
              ed.change(() => {
                ed.index.title = v;
              }),
            'Lienzo sin título',
            'Título del lienzo',
          ),
        ),
        el('p', {
          className: 'cv-hint',
          textContent:
            'Clic en un elemento para inspeccionarlo y doble clic para reescribir su texto. Arrastra un artboard por su nombre; rueda para desplazarte y Ctrl + rueda para el zoom.',
        }),
      ),
    );
  }
  if (selBoard && ed.index.boards[selBoard]) {
    kids.push(
      section(
        'Añadir',
        el(
          'div',
          { className: 'cv-inserts' },
          INSERTS.map(([label, html]) => actionButton(label, () => ed.insert(html))),
        ),
      ),
    );
  }
  ed.panel.replaceChildren(...(kids.flat(Infinity).filter((kid) => kid instanceof Node) as Node[]));
}
