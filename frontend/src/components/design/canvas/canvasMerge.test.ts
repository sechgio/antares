import { describe, expect, it } from 'vitest';
import type { CanvasBoard, DesignCanvas } from '@/api/designApi';
import { mergeCanvas } from './canvasModel';

const home: CanvasBoard = { x: 0, y: 0, w: 390, h: 844, title: 'Inicio', html: '<p>A</p>' };

function canvas(boards: Record<string, CanvasBoard>, revision = 5): DesignCanvas {
  return {
    version: 1,
    kind: 'canvas',
    id: 'c1',
    title: 'App',
    prompt: '',
    updatedAt: '',
    boards,
    order: Object.keys(boards),
    notes: {},
    revision,
  };
}

describe('mergeCanvas por artboard', () => {
  it('conserva el HTML del agente cuando tú solo moviste el artboard', () => {
    const base = canvas({ 'Home.html': home });
    const local = canvas({ 'Home.html': { ...home, x: 100 } });
    const server = canvas({ 'Home.html': { ...home, html: '<p>B</p>' } }, 6);
    const merged = mergeCanvas(base, local, server);
    expect(merged.boards['Home.html']).toEqual({ ...home, x: 100, html: '<p>B</p>' });
    expect(merged.order).toEqual(['Home.html']);
  });

  it('guarda tu edición como copia cuando los dos reescribisteis el mismo artboard', () => {
    const base = canvas({ 'Home.html': home, 'Next.html': { ...home, x: 470 } });
    const local = canvas({ 'Home.html': { ...home, html: '<p>mío</p>' }, 'Next.html': { ...home, x: 470 } });
    const server = canvas({ 'Home.html': { ...home, html: '<p>agente</p>' }, 'Next.html': { ...home, x: 470 } }, 6);
    const merged = mergeCanvas(base, local, server);
    expect(merged.boards['Home.html'].html).toBe('<p>agente</p>');
    expect(merged.boards['Home-mio.html']).toEqual({
      ...home,
      y: 964,
      title: 'Inicio (mi edición)',
      html: '<p>mío</p>',
    });
    expect(merged.order).toEqual(['Home.html', 'Home-mio.html', 'Next.html']);
  });

  it('no duplica nada si los dos escribieron el mismo HTML', () => {
    const base = canvas({ 'Home.html': home });
    const same = canvas({ 'Home.html': { ...home, html: '<p>igual</p>' } });
    expect(Object.keys(mergeCanvas(base, same, same).boards)).toEqual(['Home.html']);
  });

  it('no borra un artboard que el otro lado reescribió', () => {
    const base = canvas({ 'Home.html': home });
    const rewritten = canvas({ 'Home.html': { ...home, html: '<p>B</p>' } }, 6);
    const removed = canvas({});
    expect(mergeCanvas(base, removed, rewritten).boards['Home.html'].html).toBe('<p>B</p>');
    expect(mergeCanvas(base, rewritten, removed).boards['Home.html'].html).toBe('<p>B</p>');
  });

  it('aplica un borrado del agente sobre un artboard que no tocaste', () => {
    const base = canvas({ 'Home.html': home });
    const moved = canvas({ 'Home.html': { ...home, x: 100 } });
    const merged = mergeCanvas(base, moved, canvas({}, 6));
    expect(merged.boards).toEqual({});
    expect(merged.order).toEqual([]);
  });
});
