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

  it.each([
    { method: 'templates_list', read: api.templatesList, reply: { templates: [] } },
    { method: 'rename_patterns_get', read: api.getRenamePatterns, reply: { patterns: [] } },
  ])('dedupes concurrent $method calls', async ({ method, read, reply }) => {
    mockInvoke.mockResolvedValue(reply);
    await expect(Promise.all([read(), read()])).resolves.toEqual([reply, reply]);
    expect(mockInvoke).toHaveBeenCalledExactlyOnceWith(method, undefined);
  });

  it('shares formatos reads until each mutation invalidates the list', async () => {
    const single = { formats: [{ id: 'f1' }] };
    const pair = { formats: [{ id: 'f1' }, { id: 'f2' }] };
    mockInvoke.mockResolvedValueOnce(pair);
    await expect(Promise.all([api.formatosList(), api.formatosList()])).resolves.toEqual([pair, pair]);
    await expect(api.formatosList()).resolves.toEqual(pair);
    expect(mockInvoke).toHaveBeenCalledExactlyOnceWith('formatos_list', undefined);
    invalidateApiCache('formatos_list');
    expect(formatPlaceholderCount()).toBe(2);
    mockInvoke.mockResolvedValueOnce(single);
    await expect(api.formatosList()).resolves.toEqual(single);
    expect(formatPlaceholderCount()).toBe(1);

    mockInvoke.mockResolvedValueOnce({ format: { id: 'f2' } }).mockResolvedValueOnce(pair);
    await api.formatosUpload({ nombre: 'n', filename: 'f.pdf', content_b64: 'x' });
    await expect(api.formatosList()).resolves.toEqual(pair);
    expect(formatPlaceholderCount()).toBe(2);
    mockInvoke.mockResolvedValueOnce({ deleted: true }).mockResolvedValueOnce(single);
    await api.formatosDelete('f2');
    await expect(api.formatosList()).resolves.toEqual(single);
    expect(formatPlaceholderCount()).toBe(1);
    mockInvoke.mockResolvedValueOnce({ format: { id: 'f1' } }).mockResolvedValueOnce(single);
    await api.formatosUpdateMapping('f1', {} as never);
    await expect(api.formatosList()).resolves.toEqual(single);
    expect(mockInvoke.mock.calls.map(([method]) => method)).toEqual([
      'formatos_list', 'formatos_list',
      'formatos_upload', 'formatos_list',
      'formatos_delete', 'formatos_list',
      'formatos_update_mapping', 'formatos_list',
    ]);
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
