import { describe, expect, it } from 'vitest';
import { findTextMatches, replaceTextMatches } from '../ops/findText';
import type { CanvasLayer } from '../types';
import { boxCss } from './fixtures';

function layer(id: string, value: string, extra: Partial<CanvasLayer> = {}): CanvasLayer {
  return { id, type: 'text', name: id, value, cssVars: boxCss('0mm', '0mm', '10mm', '10mm'), ...extra } as CanvasLayer;
}

describe('findTextMatches', () => {
  it('finds every occurrence across pages in page order, case-insensitive by default', () => {
    const layers = [
      layer('b', 'Proyecto Norte', { pageIndex: 1 }),
      layer('a', 'proyecto y PROYECTO', { pageIndex: 0 }),
    ];
    const matches = findTextMatches(layers, 'proyecto');
    expect(matches.map((m) => [m.layerId, m.occurrence, m.text])).toEqual([
      ['a', 0, 'proyecto'],
      ['a', 1, 'PROYECTO'],
      ['b', 0, 'Proyecto'],
    ]);
  });

  it('respects matchCase and ignores non-text layers and empty queries', () => {
    const layers = [layer('a', 'Norte norte'), layer('f', 'norte', { type: 'field' })];
    expect(findTextMatches(layers, 'norte', { matchCase: true }).map((m) => [m.layerId, m.before])).toEqual([
      ['a', 'Norte '],
    ]);
    expect(findTextMatches(layers, '')).toEqual([]);
  });

  it('flags matches inside locked layers and their descendants', () => {
    const layers = [
      layer('g', '', { type: 'group', locked: true }),
      layer('child', 'norte', { parentId: 'g' }),
      layer('free', 'norte'),
    ];
    expect(findTextMatches(layers, 'norte').map((m) => [m.layerId, m.locked])).toEqual([
      ['child', true],
      ['free', false],
    ]);
  });
});

describe('replaceTextMatches', () => {
  it('replaces all unlocked occurrences literally and leaves other layers untouched', () => {
    const untouched = layer('c', 'sin coincidencias');
    const layers = [layer('a', 'a.b a.b'), layer('l', 'a.b', { locked: true }), untouched];
    const { layers: next, replaced } = replaceTextMatches(layers, 'a.b', '$&x');
    expect(replaced).toBe(2);
    expect(next[0].value).toBe('$&x $&x');
    expect(next[1].value).toBe('a.b');
    expect(next[2]).toBe(untouched);
  });

  it('replaces only the targeted occurrence', () => {
    const layers = [layer('a', 'uno uno uno')];
    const { layers: next, replaced } = replaceTextMatches(layers, 'uno', 'dos', {
      target: { layerId: 'a', occurrence: 1 },
    });
    expect(replaced).toBe(1);
    expect(next[0].value).toBe('uno dos uno');
  });

  it('returns the same array when nothing changes', () => {
    const layers = [layer('a', 'texto')];
    expect(replaceTextMatches(layers, 'nada', 'x').layers).toBe(layers);
    expect(replaceTextMatches(layers, 'texto', 'texto').layers).toBe(layers);
  });
});
