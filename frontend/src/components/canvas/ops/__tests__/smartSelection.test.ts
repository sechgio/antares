import { describe, expect, it } from 'vitest';
import { createLayer } from '../../constants';
import {
  detectSmartSequence,
  smartGapRect,
  tidySmartSequence,
} from '../smartSelection';

function rectAt(id: string, x: number, y: number, w = 10, h = 10) {
  return createLayer('rect', {
    id,
    cssVars: {
      ...createLayer('rect').cssVars,
      '--translate-x': `${x}mm`,
      '--translate-y': `${y}mm`,
      '--width': `${w}mm`,
      '--height': `${h}mm`,
    },
  });
}

describe('detectSmartSequence', () => {
  it('skips locked, hidden and frame layers', () => {
    const a = rectAt('a', 10, 10);
    const b = { ...rectAt('b', 30, 10), locked: true };
    const c = rectAt('c', 50, 10);
    const seq = detectSmartSequence([a, b, c], ['a', 'b', 'c'])!;
    expect(seq.ids).toEqual(['a', 'c']);
  });
});

describe('smartGapRect', () => {
  it('returns the gap rect between consecutive row items', () => {
    const a = rectAt('a', 10, 10);
    const b = rectAt('b', 30, 14, 10, 6);
    const seq = detectSmartSequence([a, b], ['a', 'b'])!;
    const rect = smartGapRect(seq, 0);
    expect(rect.x).toBe(20);
    expect(rect.w).toBe(10);
    expect(rect.y).toBe(14);
    expect(rect.h).toBe(6);
  });
});

describe('tidySmartSequence', () => {
  it('is a no-op for two layers', () => {
    const a = rectAt('a', 10, 10);
    const b = rectAt('b', 30, 10);
    const seq = detectSmartSequence([a, b], ['a', 'b'])!;
    expect(tidySmartSequence([a, b], seq)).toEqual([a, b]);
  });
});
