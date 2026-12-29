import { useEffect, useRef, useState } from 'react';
import type { RenderTask } from 'pdfjs-dist';
import {
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Minus,
  Plus,
  Printer,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import PrintModeSettings from './PrintModeSettings';
import PrintQualitySettings, { usePrintQuality } from './PrintQualitySettings';
import './print-dialog.css';
import { api } from '../../api';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import Input from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import ThemedSelect from '../ui/ThemedSelect';
import { parsePrintPages, preparePrintDocument, type PrintJob } from './printDocument';
import PaperSettings, { paperGeometry, usePrinterPaper } from './PaperSettings';

export type { PrintJob } from './printDocument';

type PreparedDocument = Awaited<ReturnType<typeof preparePrintDocument>>;
type PageMode = 'all' | 'current' | 'range';

export default function PrintDialog({ job, onClose }: { job: PrintJob | null; onClose: () => void }) {
  return job ? <PrintPreview job={job} onClose={onClose} /> : null;
}

function PrintAlert({ message, retry }: { message: string; retry?: () => void }) {
  if (!message) return null;
  return (
    <p role="alert" className="break-words text-xs text-[var(--accent-red)]">
      {message}
      {retry && (
        <Button variant="none" size="none" className="ml-2 underline" onClick={retry}>
          Reintentar
        </Button>
      )}
    </p>
  );
}

function PrintSummary({ pages, copies, doubleSided }: { pages: number; copies: number; doubleSided: boolean }) {
  const sheets = Math.ceil(pages / (doubleSided ? 2 : 1)) * copies;
  return (
    <div aria-live="polite" className="print-row text-xs text-[var(--text-secondary)] tabular-nums">
      {sheets > 0 ? (
        <>
          <span>
            {pages} {pages === 1 ? 'página' : 'páginas'} × {copies} {copies === 1 ? 'copia' : 'copias'}
          </span>
          <strong className="text-sm font-semibold text-[var(--text-primary)]">
            {sheets} {sheets === 1 ? 'hoja' : 'hojas'}
          </strong>
        </>
      ) : (
        'Revisa la selección antes de imprimir.'
      )}
    </div>
  );
}

function PrintPreview({ job, onClose }: { job: PrintJob; onClose: () => void }) {
  const [document, setDocument] = useState<PreparedDocument | null>(null);
  const [printers, setPrinters] = useState<{ name: string; default: boolean }[]>([]);
  const [printer, setPrinter] = useState('');
  const { layout, setLayout, available, loading, message, retry, sides, supportedColors, selected, setPreferred } =
    usePrinterPaper(printer);
  const { width, height, margins, valid } = paperGeometry(layout);
  const quality = usePrintQuality(printer, layout.orientation, selected);
  const [copies, setCopies] = useState('1');
  const [page, setPage] = useState(1);
  const [enlarged, setEnlarged] = useState(false);
  const [mode, setMode] = useState<PageMode>('all');
  const [range, setRange] = useState('');
  const [rendered, setRendered] = useState(0);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [queued, setQueued] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let prepared: PreparedDocument | undefined;
    const load = async () => {
      await Promise.resolve();
      if (signal.aborted) return;
      prepared = await preparePrintDocument(job, signal);
      if (signal.aborted) prepared.release();
      else setDocument(prepared);
    };
    void load().catch((err) => {
      if (!signal.aborted) setError(errorMessage(err, 'No se pudo preparar la vista previa.'));
    });
    void api
      .agentPrintersList()
      .then(({ printers }) => {
        if (signal.aborted) return;
        setPrinters(printers);
        setPrinter(printers.find((item) => item.default)?.name ?? printers[0]?.name ?? '');
        if (!printers.length) setError('No hay impresoras instaladas en Windows.');
      })
      .catch((err) => {
        if (!signal.aborted) setError(errorMessage(err, 'No se pudieron consultar las impresoras.'));
      });
    return () => {
      controller.abort();
      prepared?.release();
    };
  }, [job]);

  useEffect(() => {
    if (!document) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    const draw = async () => {
      const sheet = await document.pdf.getPage(page);
      if (cancelled || !canvas.current) return;
      const size = sheet.getViewport({ scale: 1 });
      const pageViewport = sheet.getViewport({ scale: 1600 / Math.max(size.width, size.height) });
      const ctx = canvas.current.getContext('2d');
      if (!ctx) throw new Error('No se puede mostrar la página.');
      canvas.current.width = Math.ceil(pageViewport.width);
      canvas.current.height = Math.ceil(pageViewport.height);
      task = sheet.render({ canvasContext: ctx, viewport: pageViewport });
      await task.promise;
      if (!cancelled) setRendered(page);
    };
    void draw().catch((err) => {
      if (!cancelled) setError(errorMessage(err, 'No se pudo mostrar la página.'));
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [document, page]);

  const total = document?.pdf.numPages ?? 0;
  const changePage = (next: number) => {
    setRendered(0);
    setPage(next);
    if (viewport.current) viewport.current.scrollTop = 0;
  };
  const pages =
    mode === 'range'
      ? parsePrintPages(range, total)
      : mode === 'current'
        ? [page]
        : Array.from({ length: total }, (_, i) => i + 1);
  const validCopies = /^\d{1,2}$/.test(copies) && Number(copies) > 0;
  const doubleSided = !!selected && selected.duplex !== 'none';
  const selectionValid = valid && validCopies && pages.length > 0 && total > 0;
  const locked = sending || queued;
  const ready = document && rendered === page && printer && selected && quality.selected && selectionValid && !locked;
  const close = () => {
    if (!sending) onClose();
  };
  const send = async () => {
    if (!ready || !document || !selected) return;
    setSending(true);
    setError('');
    try {
      const result = await api.printPdf({
        pdf_path: document.token,
        printer_name: printer,
        copies: Number(copies),
        pages,
        color: selected.color,
        duplex: selected.duplex,
        paper_size: selected.paper_size,
        ...(quality.selected?.value && { driver_quality: quality.selected.value }),
        orientation: layout.orientation,
        margins_mm: margins,
      });
      if (!result.queued) throw new Error(result.reason || 'Windows no confirmó el envío a la cola de impresión.');
      setQueued(true);
    } catch (err) {
      setError(errorMessage(err, 'No se pudo confirmar el envío. Revisa la cola antes de reintentar.'));
    } finally {
      setSending(false);
    }
  };

  return (
    <DialogSurface portal large labelledBy="print-title" onClose={close} className="print-dialog shadow-lg">
      <header className="print-heading">
        <span className="print-mark">
          <Printer size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="print-title" className="text-md font-semibold tracking-tight">
            Vista previa de impresión
          </h2>
          <p className="truncate text-xs text-[var(--text-secondary)]" title={document?.filename}>
            {document?.filename ?? 'Preparando documento…'}
          </p>
        </div>
        <Button
          variant="none"
          size="none"
          className="print-icon"
          aria-label="Cerrar impresión"
          disabled={sending}
          onClick={close}
        >
          <X size={18} />
        </Button>
      </header>
      <div className="print-body">
        <section aria-label="Vista previa del PDF" className="print-stage">
          <div ref={viewport} className="print-viewport">
            <div
              hidden={rendered !== page}
              className="print-sheet"
              style={{
                aspectRatio: `${width} / ${height}`,
                width: enlarged ? '56rem' : `min(100cqw, ${(100 * width) / height}cqh)`,
              }}
            >
              <div
                className="absolute"
                style={
                  valid
                    ? {
                        top: `${(100 * margins.top) / height}%`,
                        right: `${(100 * margins.right) / width}%`,
                        bottom: `${(100 * margins.bottom) / height}%`,
                        left: `${(100 * margins.left) / width}%`,
                      }
                    : undefined
                }
              >
                <canvas
                  ref={canvas}
                  aria-label={`Página ${page}`}
                  hidden={!valid}
                  className={`h-full w-full object-contain ${selected?.color === 'monochrome' ? 'grayscale' : ''}`}
                />
              </div>
            </div>
            {rendered !== page && !error && (
              <span role="status" className="m-auto flex items-center gap-2 text-sm">
                <Loader2 size={16} className="motion-safe:animate-spin" />
                Preparando vista previa…
              </span>
            )}
          </div>
          <div className="print-toolbar">
            <span className="px-2 text-xs tabular-nums text-[var(--text-secondary)]" aria-live="polite">
              {available.length ? `${layout.paper.label} · ${width} × ${height} mm` : 'Vista previa'}
            </span>
            <span className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
            <Button
              variant="none"
              size="none"
              className="print-icon"
              aria-label="Página anterior"
              disabled={locked || page <= 1}
              onClick={() => changePage(page - 1)}
            >
              <ChevronLeft size={17} />
            </Button>
            <span className="px-2 text-xs font-medium tabular-nums" aria-live="polite">
              {total ? `Página ${page} de ${total}` : '—'}
            </span>
            <Button
              variant="none"
              size="none"
              className="print-icon"
              aria-label="Página siguiente"
              disabled={locked || page >= total}
              onClick={() => changePage(page + 1)}
            >
              <ChevronRight size={17} />
            </Button>
            <span className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
            <Button
              variant="none"
              size="none"
              className="print-icon"
              aria-label={enlarged ? 'Ajustar página' : 'Ampliar página'}
              disabled={!total}
              onClick={() => setEnlarged(!enlarged)}
            >
              {enlarged ? <ZoomOut size={16} /> : <ZoomIn size={16} />}
            </Button>
          </div>
        </section>

        <section className="print-settings" aria-label="Opciones de impresión">
          <div className={`print-fields ${mode === 'range' || layout.preset === 'custom' ? 'is-compact' : ''}`}>
            <div className="print-field">
              <p>Impresora</p>
              <ThemedSelect
                aria-label="Impresora"
                disabled={locked || !printers.length}
                value={printer}
                onChange={(name) => {
                  setPrinter(name);
                  if (document && rendered === page) setError('');
                }}
                triggerClassName="print-select"
                placeholder="Seleccionar impresora"
                options={printers.map(({ name }) => ({ value: name, label: name }))}
              />
            </div>
            <div className="print-field">
              <p>Páginas</p>
              <SegmentedControl<PageMode>
                className="print-options"
                aria-label="Páginas a imprimir"
                value={mode}
                onChange={setMode}
                disabled={locked || !total}
                options={[
                  { value: 'all', label: 'Todas' },
                  { value: 'current', label: 'Actual' },
                  { value: 'range', label: 'Rango' },
                ]}
              />
              {mode === 'range' && (
                <>
                  <Input
                    className="w-full"
                    value={range}
                    onChange={(e) => setRange(e.target.value)}
                    aria-label="Rango de páginas"
                    disabled={locked}
                    placeholder="Ej. 1-3, 5, 8"
                    aria-invalid={!!range && !pages.length}
                  />
                  {range && !pages.length && (
                    <p className="text-xs text-[var(--accent-red)]">Usa páginas del 1 al {total} y rangos válidos.</p>
                  )}
                  {pages.length > 0 && !pages.includes(page) && (
                    <p className="text-xs text-[var(--text-secondary)]">La página visible queda fuera del rango.</p>
                  )}
                </>
              )}
            </div>
            <PaperSettings
              layout={layout}
              available={available}
              loading={loading}
              onChange={setLayout}
              disabled={locked}
              valid={valid}
            />
            {selected && (
              <PrintModeSettings
                sides={sides}
                supportedColors={supportedColors}
                color={selected.color}
                duplex={selected.duplex}
                disabled={locked}
                onChange={setPreferred}
              />
            )}
            <div className="print-field">
              <div className="print-quality-copies">
                <PrintQualitySettings quality={quality} disabled={locked} />
                <div className="print-field">
                  <label htmlFor="print-copies">Copias</label>
                  <div className="print-stepper">
                    <Button
                      size="none"
                      variant="none"
                      className="print-icon"
                      aria-label="Quitar copia"
                      disabled={locked || Number(copies) <= 1}
                      onClick={() => setCopies(String(Math.min(99, Number(copies) - 1)))}
                    >
                      <Minus size={15} />
                    </Button>
                    <Input
                      id="print-copies"
                      type="number"
                      min={1}
                      max={99}
                      value={copies}
                      onChange={(e) => setCopies(e.target.value)}
                      disabled={locked}
                      aria-invalid={!validCopies}
                    />
                    <Button
                      size="none"
                      variant="none"
                      className="print-icon"
                      aria-label="Añadir copia"
                      disabled={locked || Number(copies) >= 99}
                      onClick={() => setCopies(String(Math.max(1, Number(copies) + 1)))}
                    >
                      <Plus size={15} />
                    </Button>
                  </div>
                </div>
              </div>
              {!validCopies && <p className="text-xs text-[var(--accent-red)]">Elige de 1 a 99 copias.</p>}
            </div>
          </div>
          <footer className="print-footer">
            <PrintAlert message={message} retry={retry} />
            <PrintAlert message={quality.error} retry={quality.retry} />
            <PrintAlert message={error} />
            {queued ? (
              <>
                <p role="status" className="flex items-center gap-2">
                  <CheckCircle size={16} className="shrink-0 text-[var(--accent-green)]" />
                  Enviado a la cola de {printer}.
                </p>
                <Button className="w-full" onClick={close}>
                  Cerrar
                </Button>
              </>
            ) : (
              <>
                <PrintSummary
                  pages={selectionValid ? pages.length : 0}
                  copies={Number(copies)}
                  doubleSided={doubleSided}
                />
                <div className="print-actions">
                  <Button variant="secondary" disabled={sending} onClick={close}>
                    Cancelar
                  </Button>
                  <Button disabled={!ready} onClick={() => void send()}>
                    {sending ? <Loader2 size={16} className="motion-safe:animate-spin" /> : <Printer size={16} />}
                    {sending ? 'Enviando…' : 'Imprimir'}
                  </Button>
                </div>
              </>
            )}
          </footer>
        </section>
      </div>
    </DialogSurface>
  );
}
