import type { DBField, DBRecord, MappingResult, RenamePattern, ThemeConfig } from '../types';
import {
  _invoke,
  _invokeInvalidating,
  cachedInvoke,
  invalidateApiCache,
  invalidateDatabaseCaches,
} from './core';

export const catalogApi = {
  importExcel: (path: string) =>
    _invokeInvalidating<{ imported: number; inserted?: number; skipped?: number }>('db_import', invalidateDatabaseCaches, { path }),

  getFields: () => cachedInvoke('db_fields', () => _invoke<{ fields: DBField[] }>('db_fields')),

  getDbColumns: () => cachedInvoke('db_columns', () => _invoke<{ columns: string[]; records: DBRecord[]; total: number }>('db_columns')),
  dbParseMapping: (path: string, files?: string[], id_column?: string, rename_column?: string) =>
    _invoke<MappingResult>('db_parse_mapping', { path, files: files ?? [], id_column, rename_column }),

  getRenamePatterns: () => cachedInvoke('rename_patterns_get', () => _invoke<{ patterns: RenamePattern[] }>('rename_patterns_get')),

  getTheme: () => cachedInvoke('theme_get', () => _invoke<ThemeConfig>('theme_get')),
  saveTheme: (theme: ThemeConfig) => {
    const safe: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(theme)) {
      if (typeof v === 'string') safe[k] = v;
    }
    return _invokeInvalidating<ThemeConfig>('theme_save', () => invalidateApiCache('theme_get'), safe);
  },
  getPresets: () => _invoke<{ presets: string[] }>('theme_presets'),
  applyPreset: (name: string) =>
    _invokeInvalidating<ThemeConfig>('theme_preset', () => invalidateApiCache('theme_get'), { name }),
  resetTheme: () =>
    _invokeInvalidating<ThemeConfig>('theme_reset', () => invalidateApiCache('theme_get')),
};
