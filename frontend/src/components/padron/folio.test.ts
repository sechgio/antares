import { describe, expect, it } from 'vitest';
import {
  createDefaultFolioConfig,
  expectedFolioEnd,
  formatPageNumberLabel,
  getPageFolio,
  getPageNumberAppearanceStyle,
  resolvePageNumberStyle,
  resolvePhysicalFolios,
  syncFolioEndWithPageCount,
} from './folio';

describe('resolvePhysicalFolios', () => {
  it('keeps folios unique and reverses the full range for inverted numbering', () => {
    for (const pages of [2, 3, 10, 18, 50, 100]) {
      for (const folioStart of [1, 2, 5, 10]) {
        const folioEnd = expectedFolioEnd(folioStart, pages);
        const range = { folioStart, folioEnd };
        const ascending = resolvePhysicalFolios(pages, { ...range, folioInverted: false });
        const inverted = resolvePhysicalFolios(pages, { ...range, folioInverted: true });

        expect(ascending).toHaveLength(pages);
        expect(new Set(ascending).size).toBe(pages);
        expect(ascending[0]).toBe(folioStart);
        expect(ascending[pages - 1]).toBe(folioEnd);
        expect(inverted).toEqual([...ascending].reverse());
      }
    }
  });

  it('uses the configured end for a single inverted page', () => {
    expect(resolvePhysicalFolios(1, { folioStart: 5, folioEnd: 10, folioInverted: true })).toEqual([10]);
  });

  it('returns empty array for zero pages', () => {
    expect(resolvePhysicalFolios(0, { folioStart: 1, folioEnd: 50, folioInverted: false })).toEqual([]);
  });

  it('keeps the offset start when the end still matches the page count', () => {
    expect(resolvePhysicalFolios(3, { folioStart: 2, folioEnd: 3, folioInverted: false })).toEqual([2, 3, 4]);
  });
});

describe('getPageFolio', () => {
  it('returns mapped folio for valid index', () => {
    expect(getPageFolio(0, [50, 49, 48])).toBe(50);
  });

  it('falls back to index + 1 for out-of-range index', () => {
    expect(getPageFolio(5, [1, 2, 3])).toBe(6);
  });
});

describe('syncFolioEndWithPageCount', () => {
  it.each([
    { folioStart: 1, folioEnd: 2, pages: 3, expectedEnd: 3 },
    { folioStart: 5, folioEnd: 6, pages: 4, expectedEnd: 8 },
  ])('updates a synced range starting at $folioStart for $pages pages', ({ folioStart, folioEnd, pages, expectedEnd }) => {
    const prev = { ...createDefaultFolioConfig(), folioStart, folioEnd, syncedPageCount: 2 };
    const next = syncFolioEndWithPageCount(prev, pages);
    expect(next.folioEnd).toBe(expectedEnd);
    expect(next.syncedPageCount).toBe(pages);
  });

  it('preserves custom folioEnd when user changed it outside the auto window', () => {
    const prev = {
      ...createDefaultFolioConfig(),
      folioStart: 1,
      folioEnd: 99,
      syncedPageCount: 2,
    };
    const next = syncFolioEndWithPageCount(prev, 3);
    expect(next.folioEnd).toBe(99);
  });

  it('syncs null folioEnd to expected end for total pages', () => {
    const prev = createDefaultFolioConfig();
    const next = syncFolioEndWithPageCount(prev, 18);
    expect(next.folioEnd).toBe(18);
    expect(next.syncedPageCount).toBe(18);
  });
});

describe('expectedFolioEnd', () => {
  it('returns start + pages - 1', () => {
    expect(expectedFolioEnd(1, 50)).toBe(50);
    expect(expectedFolioEnd(2, 50)).toBe(51);
    expect(expectedFolioEnd(5, 1)).toBe(5);
  });
});

describe('formatPageNumberLabel', () => {
  it('formats all explicit styles without a template', () => {
    expect(formatPageNumberLabel('pagina_de', 2, 5)).toBe('Página 2 de 5');
    expect(formatPageNumberLabel('n_de', 2, 5)).toBe('2 de 5');
    expect(formatPageNumberLabel('solo', 2, 5)).toBe('2');
  });

  it('auto keeps plantilla defaults', () => {
    expect(formatPageNumberLabel('auto', 1, 3, 'service-interruption')).toBe('Página 1 de 3');
    expect(formatPageNumberLabel('auto', 1, 3, 'volante-lurigancho')).toBe('1 de 3');
    expect(formatPageNumberLabel('auto', 1, 3, 'volanteo-lurigancho-v2')).toBe('1');
    expect(formatPageNumberLabel('auto', 1, 3, 'water-cut-notice')).toBe('Página 1 de 3');
  });

  it('explicit style overrides plantilla default', () => {
    expect(formatPageNumberLabel('pagina_de', 1, 3, 'volante-lurigancho')).toBe('Página 1 de 3');
    expect(formatPageNumberLabel('solo', 4, 10, 'service-interruption')).toBe('4');
  });
});

describe('resolvePageNumberStyle', () => {
  it('passes through explicit styles', () => {
    expect(resolvePageNumberStyle('solo')).toBe('solo');
    expect(resolvePageNumberStyle('n_de')).toBe('n_de');
    expect(resolvePageNumberStyle('pagina_de')).toBe('pagina_de');
  });
});

describe('getPageNumberAppearanceStyle', () => {
  it('returns empty object when size and font stay auto', () => {
    expect(getPageNumberAppearanceStyle('auto', 'auto')).toEqual({});
  });

  it('maps size overrides to pixel font sizes', () => {
    expect(getPageNumberAppearanceStyle('sm', 'auto')).toEqual({ fontSize: '8px' });
    expect(getPageNumberAppearanceStyle('md', 'auto')).toEqual({ fontSize: '10px' });
    expect(getPageNumberAppearanceStyle('lg', 'auto')).toEqual({ fontSize: '14px' });
    expect(getPageNumberAppearanceStyle('xl', 'auto')).toEqual({ fontSize: '18px' });
  });

  it('maps font style overrides to weight and italic', () => {
    expect(getPageNumberAppearanceStyle('auto', 'normal')).toEqual({
      fontWeight: 400,
      fontStyle: 'normal',
    });
    expect(getPageNumberAppearanceStyle('auto', 'bold')).toEqual({
      fontWeight: 700,
      fontStyle: 'normal',
    });
    expect(getPageNumberAppearanceStyle('auto', 'italic')).toEqual({
      fontWeight: 400,
      fontStyle: 'italic',
    });
    expect(getPageNumberAppearanceStyle('lg', 'bold_italic')).toEqual({
      fontSize: '14px',
      fontWeight: 700,
      fontStyle: 'italic',
    });
  });
});
