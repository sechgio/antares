import { useState } from 'react';
import type { PdfImportOptionsValue, PdfImportPreflight } from '../import/pdfImportTypes';
import { DEFAULT_PDF_IMPORT_LIMITS } from '../import/pdfImportLimits';
import Button from '@/components/ui/Button';
import { DialogSurface } from '@/components/ui/Dialog';
import { countLabel } from '@/utils/format';

interface PdfImportOptionsDialogProps {
  preflight: PdfImportPreflight;
  onCancel: () => void;
  onConfirm: (options: PdfImportOptionsValue) => void;
}

export default function PdfImportOptionsDialog({
  preflight,
  onCancel,
  onConfirm,
}: PdfImportOptionsDialogProps) {
  const maxSelectablePage = Math.min(preflight.pageCount, DEFAULT_PDF_IMPORT_LIMITS.maxPages);
  const [pageStart, setPageStart] = useState(1);
  const [pageEnd, setPageEnd] = useState(Math.max(1, maxSelectablePage));
  const [mixedPagePolicy, setMixedPagePolicy] = useState<PdfImportOptionsValue['mixedPagePolicy']>('reject');

  const clampPage = (value: number, fallback: number) => {
    if (!Number.isFinite(value)) return fallback;
    return Math.min(maxSelectablePage, Math.max(1, Math.floor(value)));
  };

  return (
    <DialogSurface onClose={onCancel} onBackdropClose={() => {}} labelledBy="pdf-import-options-title" className="max-w-md p-5">
        <h2 id="pdf-import-options-title" className="text-md font-semibold">Importar PDF</h2>
        <p className="mt-1 text-sm text-[var(--cv-text-muted)]">
          {countLabel(preflight.pageCount, 'página detectada', 'páginas detectadas')}. Selecciona el rango editable.
        </p>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <label className="text-sm">
            Desde
            <input
              className="mt-1 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-input)] px-2 py-1 text-base"
              type="number"
              min={1}
              max={maxSelectablePage}
              value={pageStart}
              onChange={(event) => setPageStart(clampPage(Number(event.target.value), pageStart))}
            />
          </label>
          <label className="text-sm">
            Hasta
            <input
              className="mt-1 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-input)] px-2 py-1 text-base"
              type="number"
              min={1}
              max={maxSelectablePage}
              value={pageEnd}
              onChange={(event) => setPageEnd(clampPage(Number(event.target.value), pageEnd))}
            />
          </label>
        </div>
        {preflight.hasMixedPageSizes ? (
          <fieldset className="mt-4 space-y-2 text-sm">
            <legend className="font-medium">Tamaños de página diferentes</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="pdf-mixed-page-policy"
                checked={mixedPagePolicy === 'reject'}
                onChange={() => setMixedPagePolicy('reject')}
              />
              Rechazar importación
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="pdf-mixed-page-policy"
                checked={mixedPagePolicy === 'scale-to-first'}
                onChange={() => setMixedPagePolicy('scale-to-first')}
              />
              Escalar al primer tamaño
            </label>
          </fieldset>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onCancel}>
            Cancelar
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={pageStart > pageEnd}
            onClick={() => onConfirm({ pageStart, pageEnd, mixedPagePolicy })}
          >
            Importar
          </Button>
        </div>
    </DialogSurface>
  );
}
