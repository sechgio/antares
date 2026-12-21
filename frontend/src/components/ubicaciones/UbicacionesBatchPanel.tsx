import { lazy, Suspense, useRef, useState } from 'react';
import { ubicacionesBatchApi, type UbicacionesBatchRow } from '../../api/ubicacionesApi';
import { safeBase64ToBytes } from '../formatos/base64';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import type { useUbicacionesBatch } from './useUbicacionesBatch';

const PdfMultiViewer = lazy(() => import('../formatos/PdfMultiViewer'));
const PAGE_SIZE = 50;
const LABELS: Record<UbicacionesBatchRow['state'], string> = {
  ready: 'Lista',
  geocode: 'Por geocodificar',
  omitted: 'Omitida',
  written: 'Generada',
  failed: 'Falló',
};

export function UbicacionesBatchPanel({
  batch,
  onConfirm,
  outputReady,
  currentGeocode,
}: {
  batch: ReturnType<typeof useUbicacionesBatch>;
  onConfirm: () => void;
  outputReady: boolean;
  currentGeocode: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [page, setPage] = useState(0);
  const [opening, setOpening] = useState(false);
  const [pdf, setPdf] = useState<{ blob: Blob; filename: string; total: number } | null>(null);
  const [openError, setOpenError] = useState('');
  const report = batch.report;
  if (!report) return null;

  const rows = report.batchRows;
  const written = rows.filter((row) => row.state === 'written').length;
  const pending = rows.filter((row) => row.state === 'omitted' || row.state === 'failed').length;
  const canRetry = report.phase === 'done' && !report.options.consolidado && pending > 0;
  const canGenerate = report.phase === 'review' && rows.length > pending;
  const reviewOutdated = report.phase === 'review' && report.geocode !== currentGeocode;
  const maxPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, maxPage);
  const shown = rows.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  async function openPdf(row: UbicacionesBatchRow) {
    if (report?.phase !== 'done' || !row.pdfReceipt || opening) return;
    setOpening(true);
    setOpenError('');
    try {
      const response = await ubicacionesBatchApi.open(report.options.outputDir, row.pdfReceipt);
      const bytes = safeBase64ToBytes(response.pdfBase64);
      setPdf({
        blob: new Blob([bytes], { type: 'application/pdf' }),
        filename: response.filename,
        total: report.options.consolidado ? written : 1,
      });
    } catch (e) {
      setOpenError(errorMessage(e, 'No se pudo abrir el PDF.'));
    } finally {
      setOpening(false);
    }
  }

  if (pdf)
    return (
      <section className="flex min-h-0 flex-1 flex-col" aria-label="PDF generado">
        <header className="flex items-center justify-between border-b border-[var(--border-subtle)] p-3">
          <strong>{pdf.filename}</strong>
          <Button size="sm" variant="secondary" onClick={() => setPdf(null)}>
            Volver al lote
          </Button>
        </header>
        <Suspense fallback={<p className="p-4">Abriendo PDF…</p>}>
          <PdfMultiViewer blob={pdf.blob} desde={1} total={pdf.total} padLen={1} zoom={100} />
        </Suspense>
      </section>
    );

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4" aria-label="Revisión del lote">
      <header className="space-y-2">
        <h3 className="text-lg font-semibold">
          {report.phase === 'review' ? 'Revisión antes de generar' : 'Resultado por fila'}
        </h3>
        <p className="text-sm text-[var(--text-muted)]">
          {report.file.name} · Solo se procesa la primera hoja · {rows.length} filas · {pending} pendientes
          {report.phase === 'done' ? ` · ${written} generadas` : ''}
        </p>
        {report.phase === 'done' && <p className="text-sm break-all">Carpeta de salida: {report.options.outputDir}</p>}
        {pending > 0 && (
          <p className="text-sm text-[var(--text-muted)]">
            Corrige las filas indicadas en una copia del Excel. Conserva la hoja, el orden y los códigos.
          </p>
        )}
        {report.phase === 'done' && report.options.consolidado && pending > 0 && (
          <p className="text-sm text-[var(--text-muted)]">
            En modo consolidado, revisa el Excel corregido para generar un PDF nuevo. No se cambia el anterior.
          </p>
        )}
        {reviewOutdated && <p role="status">Cambió la geocodificación. Revisa el lote nuevamente.</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={batch.busy} onClick={batch.clear}>
            Volver a vista previa
          </Button>
          {canGenerate && (
            <Button size="sm" disabled={!outputReady || batch.busy || reviewOutdated} onClick={onConfirm}>
              Generar filas válidas
            </Button>
          )}
          {canRetry && (
            <>
              <Button size="sm" disabled={batch.busy} onClick={() => input.current?.click()}>
                Reintentar pendientes con Excel corregido
              </Button>
              <input
                ref={input}
                aria-label="Excel corregido"
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.currentTarget.value = '';
                  if (file) batch.retry(file);
                }}
              />
            </>
          )}
        </div>
      </header>
      {openError && (
        <p role="alert" className="text-[var(--accent-red)]">
          {openError}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--border-subtle)]">
              {['Hoja y fila', 'Código', 'Estado', 'Resultado'].map((title) => (
                <th className="p-2" key={title}>
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr className="border-b border-[var(--border-subtle)]" key={row.row}>
                <td className="p-2">
                  {row.sheet} · Fila {row.row}
                </td>
                <td className="p-2 break-all">{row.code}</td>
                <td className="p-2">
                  {LABELS[row.state]}
                  {row.reason && <p className="text-[var(--text-muted)]">{row.reason}</p>}
                </td>
                <td className="p-2 break-all">
                  {row.filename && (
                    <span>
                      {row.filename}
                      {row.page ? ` · Pág. ${row.page}` : ''}
                    </span>
                  )}
                  {row.pdfReceipt && (
                    <Button size="sm" variant="ghost" disabled={opening} onClick={() => void openPdf(row)}>
                      {row.page ? 'Abrir PDF consolidado' : 'Abrir PDF'}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {maxPage > 0 && (
        <footer className="flex items-center gap-2">
          <Button size="sm" variant="secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
            Anterior
          </Button>
          <span>
            {currentPage + 1} / {maxPage + 1}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={currentPage === maxPage}
            onClick={() => setPage(currentPage + 1)}
          >
            Siguiente
          </Button>
        </footer>
      )}
    </section>
  );
}
