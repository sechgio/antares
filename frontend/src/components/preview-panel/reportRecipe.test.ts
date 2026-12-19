import { describe, expect, it } from 'vitest';
import { readReportRecipe, reconcileReportRecipe } from './reportRecipe';

const recipe = {
  version: 1,
  template: 'panel.html',
  idColumn: 'NIS',
  mappings: { nis: 'NIS', direccion: 'Dirección' },
  requiresImages: false,
  exportScope: 'all',
  pdfQuality: 'high',
};

describe('report recipe', () => {
  it('retains only settings, not file paths, permissions or any source rows', () => {
    expect(readReportRecipe({ ...recipe, xlsx: 'C:\\private\\data.xlsx', rows: ['2'], token: 'ft_1' })).toEqual(recipe);
    expect(() => readReportRecipe({ ...recipe, template: '../otro.html' })).toThrow();
    expect(() => readReportRecipe({ ...recipe, version: 2 })).toThrow();
  });

  it('reuses compatible selections independent of order, warning only about lost references', () => {
    expect(reconcileReportRecipe(['Dirección', 'Otro', 'NIS'], recipe)).toEqual({
      headingsToReview: [],
      idColumn: 'NIS',
      mappings: recipe.mappings,
    });
    expect(reconcileReportRecipe(['Dirección', 'Nuevo NIS'], recipe)).toEqual({
      headingsToReview: ['NIS'],
      idColumn: '',
      mappings: { direccion: 'Dirección' },
    });
  });
});
