import { useCallback, useRef, useState } from 'react';
import {
  ubicacionesBatchApi,
  type GenerarUbicacionesParams,
  type UbicacionesBatchReview,
  type UbicacionesBatchRow,
} from '../../api/ubicacionesApi';
import { errorMessage } from '../../utils/errors';
import { acquireStagedFile } from '../../utils/stageFile';

type Options = Omit<GenerarUbicacionesParams, 'excelPath' | 'manualData'>;
type Report =
  | ({ phase: 'review'; file: File; geocode: boolean } & UbicacionesBatchReview)
  | { phase: 'done'; options: Options; file: File; batchRows: UbicacionesBatchRow[]; batchHeaders: string[] };

async function withWorkbook<T>(file: File, task: (token: string) => Promise<T>): Promise<T> {
  const handle = await acquireStagedFile(file);
  try {
    if (!handle.token) throw new Error('No se pudo preparar el Excel.');
    return await task(handle.token);
  } finally {
    handle.release();
  }
}

function requireBatchRows<T extends { batchRows: UbicacionesBatchRow[] }>(response: T): T {
  if (!Array.isArray(response.batchRows)) throw new Error('El backend no devolvió el resultado por fila.');
  return response;
}

function mergeRows(before: UbicacionesBatchRow[], after: UbicacionesBatchRow[]) {
  const updates = new Map(after.map((row) => [row.row, row]));
  return before.map((row) => updates.get(row.row) ?? row);
}

export function useUbicacionesBatch() {
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  const generation = useRef(0);

  async function run(work: () => Promise<Report>) {
    if (active.current) return;
    active.current = true;
    const version = ++generation.current;
    setBusy(true);
    setError('');
    try {
      const next = await work();
      if (version === generation.current) setReport(next);
    } catch (e) {
      if (version === generation.current) setError(errorMessage(e, 'No se pudo procesar el lote.'));
    } finally {
      setBusy(false);
      active.current = false;
    }
  }

  const clear = useCallback(() => {
    generation.current += 1;
    setReport(null);
    setError('');
  }, []);

  function review(file: File, geocode: boolean, geocodeCountry: string) {
    void run(async () => {
      const response = requireBatchRows(
        await withWorkbook(file, (token) => ubicacionesBatchApi.review(token, geocode, geocodeCountry)),
      );
      if (!response.batchRevision) throw new Error('El backend no confirmó la revisión del Excel.');
      return { phase: 'review', file, geocode, ...response };
    });
  }

  function generate(file: File, options: Options) {
    if (report?.phase !== 'review' || file !== report.file || Boolean(options.geocode) !== report.geocode) return;
    void run(async () => {
      const rows = report.batchRows.map(({ sheet, row, codeId, fingerprint }) => ({
        sheet,
        row,
        codeId,
        fingerprint,
        selected: true,
      }));
      const { batchRows } = requireBatchRows(
        await withWorkbook(file, (token) =>
          ubicacionesBatchApi.generate({ ...options, excelPath: token }, rows, report.batchRevision),
        ),
      );
      return { phase: 'done', options, file, batchRows, batchHeaders: report.batchHeaders };
    });
  }

  function retry(file: File) {
    if (report?.phase !== 'done' || report.options.consolidado) return;
    void run(async () => {
      const rows = report.batchRows.map(({ sheet, row, codeId, fingerprint, state }) => ({
        sheet,
        row,
        codeId,
        fingerprint,
        selected: state !== 'written',
      }));
      if (!rows.some((row) => row.selected)) return report;
      const options = report.options;
      const { batchRows } = requireBatchRows(
        await withWorkbook(file, (token) => ubicacionesBatchApi.generate({ ...options, excelPath: token }, rows)),
      );
      return {
        phase: 'done',
        options,
        file,
        batchRows: mergeRows(report.batchRows, batchRows),
        batchHeaders: report.batchHeaders,
      };
    });
  }

  return { report, headers: report?.batchHeaders, busy, error, clear, review, generate, retry };
}
