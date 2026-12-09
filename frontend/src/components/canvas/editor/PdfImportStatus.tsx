import type { PdfImportProgress, PdfImportReport } from '../import/pdfImportTypes';
import Button from '@/components/ui/Button';
import { countLabel } from '@/utils/format';

interface PdfImportStatusProps {
  progress: PdfImportProgress | null;
  report: PdfImportReport | null;
  error?: string | null;
  importing: boolean;
  onCancel: () => void;
}

export default function PdfImportStatus({
  progress,
  report,
  error,
  importing,
  onCancel,
}: PdfImportStatusProps) {
  if (!importing && !report && !error) return null;
  return (
    <aside className="absolute bottom-3 left-1/2 z-30 w-[min(28rem,calc(100%-1.5rem))] -translate-x-1/2 rounded-md border border-[var(--cv-border)] bg-[color:color-mix(in_srgb,var(--cv-bg)_95%,transparent)] p-3 text-sm shadow-lg" role="status">
      {progress ? (
        <div className="flex items-center justify-between gap-3">
          <span>
            PDF: {progress.stage} · página {progress.page}/{progress.totalPages || '…'} · {progress.layers} capas · {progress.skipped} omitidos
          </span>
          {importing ? (
            <Button variant="none" size="none" className="shrink-0 rounded-sm border px-2 py-1" onClick={onCancel}>
              Cancelar
            </Button>
          ) : null}
        </div>
      ) : null}
      {!progress && importing ? (
        <div className="flex items-center justify-between gap-3">
          <span>Procesando PDF…</span>
          <Button variant="none" size="none" className="shrink-0 rounded-sm border px-2 py-1" onClick={onCancel}>
            Cancelar
          </Button>
        </div>
      ) : null}
      {error ? <p className="text-accent-red">{error}</p> : null}
      {report && !importing ? (
        <p className="mt-1 text-[var(--cv-text-muted)]">
          {countLabel(report.importedCount, 'importado', 'importados')} · {countLabel(report.skippedCount, 'aproximado u omitido', 'aproximados u omitidos')}
        </p>
      ) : null}
      {report?.issues.length ? (
        <ul className="mt-1 max-h-24 overflow-auto text-[var(--cv-text-muted)]">
          {report.issues.slice(0, 5).map((issue) => (
            <li key={`${issue.pageNumber}-${issue.reason}`}>
              Página {issue.pageNumber}: {issue.message} ({issue.count})
            </li>
          ))}
        </ul>
      ) : null}
    </aside>
  );
}
