import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { TFunction } from '../../i18n';
import { getRunType, type HistoryRunRow, type RunTypeId, safeJsonParse } from './runTypes';

export const HISTORY_PAGE_SIZE = 50;
const SEARCH_DELAY_MS = 180;
const FILE_OPTION_KEYS = [
  'source',
  'source_file',
  'input_file',
  'input_path',
  'input_files',
  'mapping_path',
  'filename',
  'output_file',
  'output_filename',
  'output_path',
  'output_files',
  'saved_path',
] as const;

function normalize(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es').replaceAll('\\', '/');
}

function* storedNames(run: HistoryRunRow): Iterable<string> {
  const files = safeJsonParse<unknown>(run.files_json, null);
  if (Array.isArray(files)) {
    for (const file of files) if (typeof file === 'string') yield file;
  }
  const options = safeJsonParse<unknown>(run.options_json, null);
  if (!options || typeof options !== 'object' || Array.isArray(options)) return;
  const record = options as Record<string, unknown>;
  for (const key of FILE_OPTION_KEYS) {
    const value = record[key];
    if (typeof value === 'string') yield value;
    else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'string') yield item;
    }
  }
}

function createMatcher(query: string, t: TFunction) {
  const terms = normalize(query).split(/\s+/);
  const localized = new Intl.DateTimeFormat();
  const spanish = new Intl.DateTimeFormat('es', { dateStyle: 'long' });
  const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' });
  const paddedDate = new Intl.DateTimeFormat('es', { day: '2-digit', month: '2-digit', year: 'numeric' });
  return (run: HistoryRunRow) => {
    const runType = run.run_type || 'conversion';
    const d = new Date(run.timestamp);
    const dateTerms = Number.isNaN(d.getTime())
      ? []
      : [localized.format(d), spanish.format(d), dateTime.format(d), paddedDate.format(d)];
    const parts = [run.formato, run.patron, runType, t(getRunType(runType).labelKey), run.timestamp, ...dateTerms];
    const unmatched = new Set(terms);
    function consume(text: string) {
      const value = normalize(text);
      for (const term of unmatched) if (value.includes(term)) unmatched.delete(term);
      return unmatched.size === 0;
    }
    if (parts.some(consume)) return true;
    for (const name of storedNames(run)) if (consume(name)) return true;
    return false;
  };
}

interface MatchBuffer {
  key: string;
  matches: HistoryRunRow[];
  page: number;
  phase: 'searching' | 'done' | 'partial';
}

function snapshot(buffer: MatchBuffer) {
  const start = buffer.page * HISTORY_PAGE_SIZE;
  return {
    key: buffer.key,
    rows: buffer.matches.slice(start, start + HISTORY_PAGE_SIZE),
    total: buffer.matches.length,
    page: buffer.page,
    phase: buffer.phase,
  };
}

export function useHistorySearch(query: string, runType: RunTypeId | 'all', revision: number, t: TFunction) {
  const key = JSON.stringify([query, runType, revision]);
  const buffer = useRef<MatchBuffer | null>(null);
  const [result, setResult] = useState<ReturnType<typeof snapshot> | null>(null);

  useEffect(() => {
    if (!query) {
      buffer.current = null;
      return;
    }
    const current: MatchBuffer = { key, matches: [], page: 0, phase: 'searching' };
    buffer.current = current;
    setResult(snapshot(current));
    const timer = window.setTimeout(() => {
      const matchesQuery = createMatcher(query, t);
      const seen = new Set<number>();
      async function scan() {
        for (let offset = 0; buffer.current === current; offset += HISTORY_PAGE_SIZE) {
          const response = await api.historyList({
            limit: HISTORY_PAGE_SIZE + 1,
            offset,
            ...(runType === 'all' ? {} : { run_type: runType }),
          });
          if (buffer.current !== current) return;
          const page = response.runs;
          if (!Array.isArray(page)) throw new Error('Respuesta de historial inválida.');
          for (const run of page.slice(0, HISTORY_PAGE_SIZE)) {
            if (matchesQuery(run) && !seen.has(run.id)) {
              seen.add(run.id);
              current.matches.push(run);
            }
          }
          if (page.length <= HISTORY_PAGE_SIZE) current.phase = 'done';
          setResult(snapshot(current));
          if (current.phase === 'done') return;
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        }
      }
      void scan().catch(() => {
        if (buffer.current !== current) return;
        current.phase = 'partial';
        setResult(snapshot(current));
      });
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      if (buffer.current === current) buffer.current = null;
    };
  }, [key, query, runType, t]);

  const goToPage = (page: number) => {
    const current = buffer.current;
    if (current?.key === key && page >= 0 && page * HISTORY_PAGE_SIZE < current.matches.length) {
      current.page = page;
      setResult(snapshot(current));
    }
  };
  if (!query) return null;
  return {
    ...(result?.key === key ? result : snapshot({ key, matches: [], page: 0, phase: 'searching' })),
    goToPage,
  };
}
