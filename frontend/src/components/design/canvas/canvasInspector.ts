import { el } from './canvasFrame';

type Kid = Node | string | null | undefined | false;
export type Edit = (fn: () => void) => void;

export interface StyleCtx {
  style: CSSStyleDeclaration;
  computed: CSSStyleDeclaration | null;
  edit: Edit;
}

const LENGTH_PX = /^-?\d+(\.\d+)?$/;
const ICONS: Record<string, string> = {
  copy: 'M8 8h12v12H8zM4 16V4h12',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  up: 'm6 15 6-6 6 6',
  down: 'm6 9 6 6 6-6',
  left: 'M4 6h16M4 12h10M4 18h14',
  center: 'M4 6h16M7 12h10M5 18h14',
  right: 'M4 6h16M10 12h10M6 18h14',
};

export function icon(name: keyof typeof ICONS): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export const iconButton = (name: keyof typeof ICONS, label: string, onclick: () => void, disabled = false) =>
  el('button', { type: 'button', className: 'cv-icon', title: label, ariaLabel: label, disabled, onclick }, icon(name));

export const actionButton = (label: string, onclick: () => void, className = 'cv-btn') =>
  el('button', { type: 'button', className, textContent: label, onclick });

export function section(title: string, ...kids: Array<Kid | Kid[]>) {
  return el('section', { className: 'cv-sec' }, el('h5', { textContent: title }), ...kids.flat());
}

export const pair = (a: Node, b: Node) => el('div', { className: 'cv-pair' }, a, b);

export function row(label: string, ...value: Kid[]) {
  return el(
    'label',
    { className: 'cv-prop' },
    el('span', { className: 'cv-prop-label', textContent: label }),
    el('span', { className: 'cv-prop-value' }, ...value),
  );
}

const stripPx = (value: string) => value.trim().replace(/^(-?\d+(?:\.\d+)?)px$/i, '$1');

export function toHex(value: string): string {
  const v = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(v)) return `#${[...v.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  const m = v.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?/i);
  if (!m) return '';
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return '';
  return `#${[m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('')}`;
}

function setStyle(ctx: StyleCtx, prop: string, value: string, length: boolean) {
  const v = value.trim();
  ctx.edit(() => {
    if (!v) ctx.style.removeProperty(prop);
    else ctx.style.setProperty(prop, length && LENGTH_PX.test(v) ? `${v}px` : v);
  });
}

const computedOf = (ctx: StyleCtx, prop: string) => ctx.computed?.getPropertyValue(prop).trim() ?? '';

export function textInput(value: string, set: (value: string) => void, placeholder = '', label = '') {
  return el('input', {
    value,
    placeholder,
    ariaLabel: label || null,
    onchange: (e: Event) => set((e.target as HTMLInputElement).value),
  });
}

export function lengthRow(ctx: StyleCtx, label: string, prop: string, step = 1, length = true) {
  const current = stripPx(ctx.style.getPropertyValue(prop));
  const input = textInput(current, (v) => setStyle(ctx, prop, v, length), stripPx(computedOf(ctx, prop)), label);
  const bump = (dir: 1 | -1) => () => {
    const base = Number(input.value || input.placeholder);
    if (!Number.isFinite(base)) return;
    const next = Math.round((base + dir * step) * 100) / 100;
    setStyle(ctx, prop, String(next), length);
  };
  return row(
    label,
    el('button', {
      type: 'button',
      className: 'cv-step',
      textContent: '−',
      ariaLabel: `Reducir ${label}`,
      onclick: bump(-1),
    }),
    input,
    el('button', {
      type: 'button',
      className: 'cv-step',
      textContent: '+',
      ariaLabel: `Aumentar ${label}`,
      onclick: bump(1),
    }),
  );
}

export function selectRow(
  label: string,
  options: ReadonlyArray<readonly [string, string]>,
  current: string,
  set: (value: string) => void,
  placeholder = '–',
) {
  const known = options.some(([value]) => value === current);
  const select = el(
    'select',
    { className: 'cv-select', ariaLabel: label, onchange: (e: Event) => set((e.target as HTMLSelectElement).value) },
    el('option', { value: '', textContent: placeholder, selected: !current }),
    !known && current ? el('option', { value: current, textContent: current, selected: true }) : null,
    options.map(([value, text]) => el('option', { value, textContent: text, selected: value === current })),
  );
  return row(label, select);
}

export function styleSelect(
  ctx: StyleCtx,
  label: string,
  prop: string,
  options: ReadonlyArray<readonly [string, string]>,
) {
  const computed = computedOf(ctx, prop);
  const shown = options.find(([value]) => value === computed)?.[1] ?? computed;
  return selectRow(
    label,
    options,
    ctx.style.getPropertyValue(prop).trim(),
    (v) => setStyle(ctx, prop, v, false),
    shown ? `${shown}` : '–',
  );
}

export function colorRow(ctx: StyleCtx, label: string, prop: string) {
  const inline = ctx.style.getPropertyValue(prop).trim();
  const computed = toHex(computedOf(ctx, prop));
  const shown = toHex(inline) || computed;
  const swatch = el('input', {
    type: 'color',
    className: 'cv-swatch',
    value: shown || '#000000',
    ariaLabel: `Elegir ${label.toLowerCase()}`,
    onchange: (e: Event) => setStyle(ctx, prop, (e.target as HTMLInputElement).value, false),
  });
  if (!shown) swatch.classList.add('is-empty');
  return row(
    label,
    swatch,
    textInput(toHex(inline) || inline, (v) => setStyle(ctx, prop, v, false), computed || 'ninguno', label),
  );
}

export function quadRow(ctx: StyleCtx, label: string, base: 'padding' | 'margin') {
  const sides: Array<[string, string]> = [
    ['top', 'Arriba'],
    ['right', 'Derecha'],
    ['bottom', 'Abajo'],
    ['left', 'Izquierda'],
  ];
  return el(
    'div',
    { className: 'cv-quad' },
    el('span', { className: 'cv-quad-label', textContent: label }),
    el(
      'div',
      { className: 'cv-quad-grid' },
      sides.map(([side, name]) => {
        const prop = `${base}-${side}`;
        return el(
          'label',
          { className: 'cv-quad-cell', title: `${label} · ${name}` },
          el('em', { textContent: name[0] }),
          textInput(
            stripPx(ctx.style.getPropertyValue(prop)),
            (v) => setStyle(ctx, prop, v, true),
            stripPx(computedOf(ctx, prop)),
            `${label} ${name.toLowerCase()}`,
          ),
        );
      }),
    ),
  );
}

export function alignRow(ctx: StyleCtx) {
  const current = ctx.style.getPropertyValue('text-align').trim() || computedOf(ctx, 'text-align');
  const options: Array<[string, keyof typeof ICONS, string]> = [
    ['left', 'left', 'Alinear a la izquierda'],
    ['center', 'center', 'Centrar'],
    ['right', 'right', 'Alinear a la derecha'],
  ];
  return el(
    'div',
    { className: 'cv-prop cv-prop-seg' },
    el('span', { className: 'cv-prop-label', textContent: 'Alineación' }),
    el(
      'span',
      { className: 'cv-seg', ariaLabel: 'Alineación del texto' },
      options.map(([value, name, text]) => {
        const node = iconButton(name, text, () => setStyle(ctx, 'text-align', value, false));
        node.setAttribute('aria-pressed', String(current === value || (value === 'left' && current === 'start')));
        return node;
      }),
    ),
  );
}
