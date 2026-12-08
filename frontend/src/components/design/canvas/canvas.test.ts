import { toHex } from './canvasInspector';
import { describe, expect, it } from 'vitest';
import type { DesignCanvas } from '@/api/designApi';
import { freshName, indexFromCanvas, mergeCanvas } from './canvasModel';
import { frameDocument, fragmentFromFrame } from './canvasFrame';
import { linkTarget } from './canvasPlayer';

const canvas: DesignCanvas = {
  version: 1,
  kind: 'canvas',
  id: 'c1',
  title: 'App',
  prompt: '',
  updatedAt: '',
  boards: {
    'Home.html': { x: 0, y: 0, w: 390, h: 844, title: 'Inicio', html: '<p>hola</p>' },
    'Board.html': { x: 470, y: 0, w: 390, h: 844, html: '<p>dos</p>' },
  },
  order: ['Home.html', 'Board.html'],
  notes: { n1: { x: -300, y: 0, text: 'Idea', fill: 'yellow' } },
};

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('canvasFrame', () => {
  it('pinta el fragmento sin scripts ni redirecciones y con CSP', () => {
    const html = frameDocument(
      '<script>alert(1)</script><meta http-equiv="refresh" content="0;url=https://x"><base href="https://x/"><p>ok</p>',
    );
    expect(html).not.toMatch(/alert\(1\)/);
    expect(html).not.toMatch(/refresh/);
    expect(html).not.toMatch(/<base/);
    expect(html).toMatch(/Content-Security-Policy/);
    expect(html).toMatch(/script-src 'none'/);
  });

  it('conserva :host en el ida y vuelta y descarta el estilo del editor', () => {
    const fragment = '<style>:host{background:#000}</style><p contenteditable="plaintext-only">texto</p>';
    const doc = parse(frameDocument(fragment, '[contenteditable]{outline:none}'));
    expect(doc.querySelector('body style')?.textContent).toBe(':root>body{background:#000}');
    const back = fragmentFromFrame(doc);
    expect(back).toBe('<style>:host{background:#000}</style><p>texto</p>');
  });
});

describe('canvasEditor helpers', () => {
  it('separa la geometría del HTML y copia las notas', () => {
    const index = indexFromCanvas(canvas);
    expect(index.boards['Home.html']).toEqual({ x: 0, y: 0, w: 390, h: 844, title: 'Inicio' });
    index.notes.n1.text = 'otra';
    expect(canvas.notes.n1.text).toBe('Idea');
  });

  it('elige un nombre de artboard libre', () => {
    const index = indexFromCanvas(canvas);
    expect(freshName(index, 'Board')).toBe('Board-2.html');
    expect(freshName(index, 'Nuevo')).toBe('Nuevo.html');
  });
});

describe('linkTarget', () => {
  it('normaliza enlaces relativos entre artboards', () => {
    expect(linkTarget('./Home.html#top')).toBe('Home.html');
    expect(linkTarget('Board.html')).toBe('Board.html');
    expect(linkTarget('')).toBeNull();
    expect(linkTarget(null)).toBeNull();
  });
});

describe('mergeCanvas', () => {
  it('conserva lo que cambiaste tú y lo que cambió el agente en artboards distintos', () => {
    const base = canvas;
    const local = {
      ...canvas,
      boards: { ...canvas.boards, 'Home.html': { ...canvas.boards['Home.html'], html: '<p>mío</p>' } },
    };
    const server = {
      ...canvas,
      revision: 7,
      boards: {
        ...canvas.boards,
        'Board.html': { ...canvas.boards['Board.html'], html: '<p>agente</p>' },
        'New.html': { x: 0, y: 900, w: 100, h: 100, html: '<p>nuevo</p>' },
      },
      order: [...canvas.order, 'New.html'],
    };
    const merged = mergeCanvas(base, local, server);
    expect(merged.boards['Home.html'].html).toBe('<p>mío</p>');
    expect(merged.boards['Board.html'].html).toBe('<p>agente</p>');
    expect(merged.order).toEqual(['Home.html', 'Board.html', 'New.html']);
    expect(merged.revision).toBe(7);
  });

  it('respeta un borrado local y uno del agente', () => {
    const local = { ...canvas, boards: { 'Board.html': canvas.boards['Board.html'] }, order: ['Board.html'] };
    const server = { ...canvas, notes: {} };
    const merged = mergeCanvas(canvas, local, server);
    expect(merged.order).toEqual(['Board.html']);
    expect(merged.notes).toEqual({});
  });
});

describe('toHex', () => {
  it('normaliza colores CSS para el selector', () => {
    expect(toHex('rgb(20, 22, 26)')).toBe('#14161a');
    expect(toHex('#FFF')).toBe('#ffffff');
    expect(toHex('rgba(0, 0, 0, 0)')).toBe('');
    expect(toHex('red')).toBe('');
  });
});
