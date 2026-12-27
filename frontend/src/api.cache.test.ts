import { formatPlaceholderCount } from './api/formatosApi';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { api, invalidateApiCache } from './api';
import { cachedInvoke } from './api/core';

const mockInvoke = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  invalidateApiCache();
  window.electronAPI = {
    invoke: mockInvoke,
    onNotify: vi.fn(() => () => {}),
  } as any;
});

describe('api cache dedupe', () => {
  it('retira los resultados vencidos aunque nadie vuelva a pedirlos y cancela el vencimiento al invalidar', async () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn(async () => ({ records: [1] }));
      await cachedInvoke('db_columns', load, 100);
      expect(vi.getTimerCount()).toBe(1);
      invalidateApiCache('db_columns');
      expect(vi.getTimerCount()).toBe(0);
      await cachedInvoke('db_columns', load, 100);
      await vi.advanceTimersByTimeAsync(100);
      expect(vi.getTimerCount()).toBe(0);
      vi.setSystemTime(Date.now() - 50);
      await cachedInvoke('db_columns', load, 100);
      expect(load).toHaveBeenCalledTimes(3);
      invalidateApiCache();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dedupes concurrent templatesList calls', async () => {
    mockInvoke.mockImplementation(async () => ({ templates: [] }));
    const [a, b] = await Promise.all([api.templatesList(), api.templatesList()]);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith('templates_list', undefined);
    expect(a).toEqual({ templates: [] });
    expect(b).toEqual({ templates: [] });
  });

  it('reserva el último número de formatos incluso al invalidar la caché', async () => {
    mockInvoke.mockResolvedValueOnce({ formats: [{ id: 'a' }, { id: 'b' }] });
    await api.formatosList();
    invalidateApiCache('formatos_list');
    expect(formatPlaceholderCount()).toBe(2);
    mockInvoke.mockResolvedValueOnce({ formats: [{ id: 'a' }] });
    await api.formatosList();
    expect(formatPlaceholderCount()).toBe(1);
  });

  it('shares formatos reads until each mutation invalidates the list', async () => {
    const firstList = { formats: [{ id: 'f1' }] };
    mockInvoke.mockResolvedValueOnce(firstList);
    await expect(Promise.all([api.formatosList(), api.formatosList()])).resolves.toEqual([firstList, firstList]);
    await expect(api.formatosList()).resolves.toEqual(firstList);
    expect(mockInvoke).toHaveBeenCalledExactlyOnceWith('formatos_list', undefined);
    mockInvoke.mockResolvedValueOnce({ format: { id: 'f2' } });
    await api.formatosUpload({ nombre: 'n', filename: 'f.pdf', content_b64: 'x' });
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    mockInvoke.mockResolvedValueOnce({ formats: [{ id: 'f1' }, { id: 'f2' }] });
    await api.formatosList();
    expect(mockInvoke).toHaveBeenCalledTimes(3);
    expect(formatPlaceholderCount()).toBe(2);
    mockInvoke.mockResolvedValueOnce({ deleted: true });
    await api.formatosDelete('f2');
    expect(mockInvoke).toHaveBeenCalledTimes(4);
    mockInvoke.mockResolvedValueOnce({ formats: [{ id: 'f1' }] });
    await api.formatosList();
    expect(mockInvoke).toHaveBeenCalledTimes(5);
    expect(formatPlaceholderCount()).toBe(1);
    mockInvoke.mockResolvedValueOnce({ format: { id: 'f1' } });
    await api.formatosUpdateMapping('f1', {} as never);
    expect(mockInvoke).toHaveBeenCalledTimes(6);
    mockInvoke.mockResolvedValueOnce({ formats: [{ id: 'f1' }] });
    await api.formatosList();
    expect(mockInvoke).toHaveBeenCalledTimes(7);
  });

  it('shares concurrent field reads and refreshes the cache on demand', async () => {
    const first = { fields: [] };
    mockInvoke.mockResolvedValueOnce(first);
    await expect(Promise.all([api.getFields(), api.getFields(), api.getFields()])).resolves.toEqual([first, first, first]);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    invalidateApiCache('db_fields');
    const refreshed = { fields: [{ name: 'codigo', type: 'TEXT' }] };
    mockInvoke.mockResolvedValueOnce(refreshed);
    await expect(api.getFields()).resolves.toEqual(refreshed);
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });

  it('dedupes concurrent getRenamePatterns calls', async () => {
    mockInvoke.mockResolvedValue({ patterns: [] });
    const [a, b] = await Promise.all([api.getRenamePatterns(), api.getRenamePatterns()]);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ patterns: [] });
    expect(b).toEqual({ patterns: [] });
  });

  it('shares in-flight column reads and discards their stale cache entry after import', async () => {
    let resolveColumns: (value: { columns: string[]; records: any[]; total: number }) => void = () => {};
    const pendingColumns = new Promise<{ columns: string[]; records: any[]; total: number }>((resolve) => {
      resolveColumns = resolve;
    });
    mockInvoke.mockImplementation((method: string) => {
      if (method === 'db_columns') return pendingColumns;
      if (method === 'db_import') return Promise.resolve({ imported: 1 });
      throw new Error(`Unexpected method: ${method}`);
    });

    const staleReads = Promise.all([api.getDbColumns(), api.getDbColumns()]);
    await Promise.resolve();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    await api.importExcel('catalogo.xlsx');
    const stale = { columns: ['old'], records: [], total: 0 };
    resolveColumns(stale);
    await expect(staleReads).resolves.toEqual([stale, stale]);

    mockInvoke.mockResolvedValueOnce({ columns: ['new'], records: [], total: 0 });
    await expect(api.getDbColumns()).resolves.toEqual({ columns: ['new'], records: [], total: 0 });
    expect(mockInvoke).toHaveBeenCalledTimes(3);
  });

  it('invalidates fields and columns together after catalog mutations', async () => {
    mockInvoke
      .mockResolvedValueOnce({ fields: [{ name: 'codigo', type: 'TEXT' }] })
      .mockResolvedValueOnce({ columns: ['codigo'], records: [], total: 0 });
    await api.getFields();
    await api.getDbColumns();

    mockInvoke.mockResolvedValueOnce({ imported: 1 });
    await api.importExcel('catalogo.xlsx');

    mockInvoke
      .mockResolvedValueOnce({ fields: [{ name: 'codigo', type: 'TEXT' }, { name: 'marca', type: 'TEXT' }] })
      .mockResolvedValueOnce({ columns: ['codigo', 'marca'], records: [], total: 0 });
    await api.getFields();
    await api.getDbColumns();

    expect(mockInvoke).toHaveBeenCalledTimes(5);
  });

  it('shares theme reads until a mutating call invalidates the cache', async () => {
    mockInvoke.mockResolvedValueOnce({ name: 'a' });
    await Promise.all([api.getTheme(), api.getTheme()]);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    await api.getTheme();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    mockInvoke.mockResolvedValueOnce({ name: 'b' });
    await api.saveTheme({ name: 'b' } as any);
    mockInvoke.mockResolvedValueOnce({ name: 'b' });
    await api.getTheme();
    expect(mockInvoke).toHaveBeenCalledTimes(3);
  });

  it('retries a failed invoke and caches the successful result', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('fail'));
    await expect(api.formats()).rejects.toThrow('fail');
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    mockInvoke.mockResolvedValueOnce({ formats: ['PNG'] });
    const res = await api.formats();
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    expect(res).toEqual({ formats: ['PNG'] });
    await expect(api.formats()).resolves.toEqual(res);
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });

  it('invalidateApiCache without key clears all', async () => {
    mockInvoke.mockResolvedValue({ formats: ['JPEG'] });
    await api.formats();
    mockInvoke.mockResolvedValue({ fields: [] });
    await api.getFields();
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    invalidateApiCache();
    mockInvoke.mockResolvedValue({ formats: ['JPEG'] });
    await api.formats();
    mockInvoke.mockResolvedValue({ fields: [] });
    await api.getFields();
    expect(mockInvoke).toHaveBeenCalledTimes(4);
  });
});
