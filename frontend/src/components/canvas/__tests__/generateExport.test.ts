import { describe, expect, it } from 'vitest';
import { selectGenerateRowIndices } from '../ops/generateExport';

describe('selectGenerateRowIndices', () => {
  it('returns [] for empty rows', () => {
    expect(
      selectGenerateRowIndices({
        rows: [],
        rowIndex: 0,
        exportScope: 'all',
        idColumn: 'ID',
        requiresImages: false,
        images: [],
      }),
    ).toEqual([]);
  });

  it("includes the current row when exportScope is 'single' and images aren't required", () => {
    const rows = [{ ID: 'A' }, { ID: 'B' }];
    expect(
      selectGenerateRowIndices({
        rows,
        rowIndex: 1,
        exportScope: 'single',
        idColumn: 'ID',
        requiresImages: false,
        images: [],
      }),
    ).toEqual([1]);
  });

  it.each([
    ['ID', 'A-1.jpg', [0]],
    ['ID', 'unrelated.txt', []],
    ['', 'A-1.jpg', []],
  ] as const)('selects a single row for id column "%s" and file "%s"', (idColumn, filename, expected) => {
    expect(selectGenerateRowIndices({
      rows: [{ ID: 'A' }],
      rowIndex: 0,
      exportScope: 'single',
      idColumn,
      requiresImages: true,
      images: [new File([], filename)],
    })).toEqual(expected);
  });

  it("returns all row indices in 'all' scope when images aren't required", () => {
    const rows = [{ ID: 'A' }, { ID: 'B' }, { ID: 'C' }];
    expect(
      selectGenerateRowIndices({
        rows,
        rowIndex: 0,
        exportScope: 'all',
        idColumn: 'ID',
        requiresImages: false,
        images: [],
      }),
    ).toEqual([0, 1, 2]);
  });

  it("filters out rows in 'all' scope when images are required and missing", () => {
    const rows = [{ ID: 'A' }, { ID: 'B' }];
    const images = [new File([], 'A-1.jpg')];
    expect(
      selectGenerateRowIndices({
        rows,
        rowIndex: 0,
        exportScope: 'all',
        idColumn: 'ID',
        requiresImages: true,
        images,
      }),
    ).toEqual([0]);
  });

  it("filtra por la fila de rowIndex, no por la primera, en scope 'single'", () => {
    const rows = [{ ID: 'A-1' }, { ID: 'B-2' }, { ID: 'C-3' }];
    expect(
      selectGenerateRowIndices({
        rows,
        rowIndex: 1,
        exportScope: 'single',
        idColumn: 'ID',
        requiresImages: true,
        images: [new File(['x'], 'A-1.jpg', { type: 'image/jpeg' })],
      }),
    ).toEqual([]);
  });
});
