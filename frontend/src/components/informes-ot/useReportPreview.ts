import { useEffect, useMemo, useReducer } from 'react';
import { otApi, type OtInputs, type OtRow } from '../../api/informesOtApi';
import { safeBase64ToBytes } from '../formatos/base64';
import { previewPdf } from './usePdfDetail';

type Preview = { pages?: string[]; pdf?: Blob; error?: string };

function item({ row, revision, photos }: OtRow) {
  return { row, revision, photos: photos.slice(0, 3) };
}

function keyOf(row: OtRow) {
  return JSON.stringify(item(row));
}

function release(preview: Preview) {
  for (const page of preview.pages ?? []) {
    if (page.startsWith('blob:')) URL.revokeObjectURL(page);
  }
}

async function render(sources: OtInputs, row: OtRow): Promise<Preview> {
  const pages: string[] = [];
  try {
    const { image, first_pages, pdf_base64 } = await otApi.preview({
      ...sources,
      full_document: true,
      pdf_preview: true,
      items: [item(row)],
    });
    const pdf = previewPdf(pdf_base64);
    for (const src of [...(first_pages ?? []), image]) {
      const prefix = 'data:image/png;base64,';
      if (src.startsWith(prefix) && URL.createObjectURL) {
        const bytes = safeBase64ToBytes(src.slice(prefix.length));
        pages.push(URL.createObjectURL(new Blob([bytes], { type: 'image/png' })));
      } else {
        pages.push(src);
      }
    }
    return { pages, pdf };
  } catch (error) {
    release({ pages });
    return { error: String(error) };
  }
}

function previewBatch(sources: OtInputs) {
  const cache = new Map<string, Preview>();
  let valid = new Set<string>();
  let pending = false;

  function remove(key: string) {
    const preview = cache.get(key);
    if (preview) release(preview);
    cache.delete(key);
  }

  function retain(keys: Set<string>) {
    valid = keys;
    for (const key of cache.keys()) {
      if (!valid.has(key)) remove(key);
    }
  }

  async function load(row: OtRow) {
    const key = keyOf(row);
    if (pending || cache.has(key)) return;
    pending = true;
    const preview = await render(sources, row);
    pending = false;
    if (valid.has(key)) cache.set(key, preview);
    else release(preview);
  }

  return { cache, retain, remove, load, busy: () => pending };
}

export function useReportPreview(
  sources: OtInputs,
  rows: OtRow[],
  row: OtRow | undefined,
  paused: boolean,
  next?: OtRow,
  previous?: OtRow,
) {
  const batch = useMemo(() => previewBatch(sources), [sources]);
  const entries = useMemo(() => new Map(rows.map((r) => [keyOf(r), r])), [rows]);
  const [version, refresh] = useReducer((n: number) => n + 1, 0);
  const key = row && keyOf(row);
  const current = key ? batch.cache.get(key) : undefined;
  let ready = 0;
  let failed = 0;
  let firstMissing: OtRow | undefined;
  for (const [id, entry] of entries) {
    const preview = batch.cache.get(id);
    if (!preview) firstMissing ??= entry;
    else if (preview.pages?.length === 3) ready++;
    else failed++;
  }

  useEffect(() => () => batch.retain(new Set()), [batch]);
  useEffect(() => batch.retain(new Set(entries.keys())), [batch, entries]);

  useEffect(() => {
    if (paused || batch.busy() || !firstMissing) return;
    const missing = (candidate?: OtRow) => candidate && !batch.cache.has(keyOf(candidate));
    const target = [row, next, previous].find(missing) ?? firstMissing;
    if (target === row && batch.cache.size === 0) {
      void batch.load(target).then(refresh);
      return;
    }
    const delay = target === row ? 60 : batch.cache.size === 1 ? 250 : 15;
    const timer = window.setTimeout(() => {
      void batch.load(target).then(refresh);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [batch, firstMissing, row, next, previous, paused, version]);
  return {
    current,
    ready,
    failed,
    total: entries.size,
    reload() {
      if (key) batch.remove(key);
      refresh();
    },
  };
}
