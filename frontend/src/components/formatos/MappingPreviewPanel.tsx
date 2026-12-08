import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { api } from '../../api';
import type { VisualMapping } from '../../types';
import MappingOverlay from './MappingOverlay';
import { pageWidthCss } from './formatHelpers';
import type { PdfPageSize } from './mappingCoords';
import {
  formatMappingLoadError,
  isStaleBackendError,
  renderMappingPageToDataUrl,
  withMappingLoadTimeout,
} from './mappingPdfRender';
import Button from '@/components/ui/Button';

interface MappingPreviewPanelProps {
  formatId: string;
  mapping: VisualMapping;
  onChange: (mapping: VisualMapping) => void;
  zoom: number;
  previewBlob?: Blob | null;
  sampleNumber?: number;
}

type LoadStage = 'rendering' | 'template' | 'idle';

const CONTAINER_WIDTH_RELOAD_THRESHOLD = 48;
// Must stay in sync with _MAX_PREVIEW_WIDTH in backend/handlers/formatos.py.
const MAX_RENDER_WIDTH = 4000;
const RENDER_PIXEL_RATIO = 2;
const ZOOM_SETTLE_MS = 250;
const UPSCALE_TOLERANCE = 1.1;

async function loadPdfFromBlob(blob: Blob): Promise<PDFDocumentProxy> {
  const { ensurePdfJs } = await import('../sellador/pdfjs');
  const pdfjs = await ensurePdfJs();
  const ab = await blob.arrayBuffer();
  return pdfjs.getDocument({ data: new Uint8Array(ab) }).promise;
}

async function loadPdfFromBase64(pdfBase64: string): Promise<PDFDocumentProxy> {
  const { ensurePdfJs } = await import('../sellador/pdfjs');
  const { safeBase64ToBytes } = await import('./base64');
  const pdfjs = await ensurePdfJs();
  return pdfjs.getDocument({ data: safeBase64ToBytes(pdfBase64) }).promise;
}

export default function MappingPreviewPanel({
  formatId,
  mapping,
  onChange,
  zoom,
  previewBlob = null,
  sampleNumber = 1234,
}: MappingPreviewPanelProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const previewBlobRef = useRef(previewBlob);
  previewBlobRef.current = previewBlob;
  const loadGenerationRef = useRef(0);
  const cachedImageRef = useRef<{ url: string; size: PdfPageSize } | null>(null);
  const lastLoadTargetRef = useRef({ formatId: '', pageNum: 0 });
  const [pageImageUrl, setPageImageUrl] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState<PdfPageSize | null>(null);
  const [loading, setLoading] = useState(true);
  const [stage, setStage] = useState<LoadStage>('rendering');
  const [error, setError] = useState<string | null>(null);
  const [renderKey, setRenderKey] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [settledZoom, setSettledZoom] = useState(zoom);
  const [requestedWidth, setRequestedWidth] = useState(0);
  // Widest image the backend actually returned when it delivered less than
  // asked (it caps preview DPI); asking for more would return the same image.
  const backendCeilingRef = useRef<number | null>(null);

  const pageNum = Math.max(1, mapping.page + 1);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return undefined;

    const updateWidth = () => {
      const next = Math.max(node.clientWidth - 32, 200);
      setContainerWidth((prev) => {
        if (prev > 0 && Math.abs(next - prev) < CONTAINER_WIDTH_RELOAD_THRESHOLD) return prev;
        return next;
      });
    };

    updateWidth();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setSettledZoom(zoom), ZOOM_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [zoom]);

  // Only ask for a bigger image when the current one would look blurry; zooming
  // out or shrinking the panel keeps the sharper image already loaded.
  const neededWidth = containerWidth > 0
    ? Math.min(
      Math.round(containerWidth * (Math.max(settledZoom, 100) / 100) * RENDER_PIXEL_RATIO),
      MAX_RENDER_WIDTH,
    )
    : 0;
  useEffect(() => {
    if (neededWidth <= 0) return;
    const target = Math.min(neededWidth, backendCeilingRef.current ?? Infinity);
    setRequestedWidth((prev) => (prev > 0 && target <= prev * UPSCALE_TOLERANCE ? prev : target));
  }, [neededWidth]);

  useEffect(() => {
    if (requestedWidth <= 0) return undefined;

    const generation = ++loadGenerationRef.current;
    const targetChanged =
      lastLoadTargetRef.current.formatId !== formatId
      || lastLoadTargetRef.current.pageNum !== pageNum;
    if (targetChanged) {
      cachedImageRef.current = null;
      backendCeilingRef.current = null;
      lastLoadTargetRef.current = { formatId, pageNum };
    }
    const hasCachedImage = cachedImageRef.current !== null;

    setLoading(true);
    setStage('rendering');
    setError(null);
    if (!hasCachedImage) {
      setPageImageUrl(null);
      setPageSize(null);
    }


    async function renderFromPdf(pdf: PDFDocumentProxy) {
      const targetPage = Math.min(pageNum, pdf.numPages);
      const rendered = await renderMappingPageToDataUrl(pdf, targetPage, requestedWidth, 1);
      if (generation !== loadGenerationRef.current) return false;
      cachedImageRef.current = { url: rendered.url, size: rendered.pageSize };
      setPageImageUrl(rendered.url);
      setPageSize(rendered.pageSize);
      setLoading(false);
      return true;
    }

    async function tryBackendRender() {
      const res = await api.formatosRenderTemplatePage({
        format_id: formatId,
        page_num: pageNum,
        max_width: requestedWidth,
      });
      if (generation !== loadGenerationRef.current) return false;
      if (res.rendered_width && res.rendered_width < requestedWidth * 0.95) {
        backendCeilingRef.current = res.rendered_width;
      }
      const url = `data:${res.mime_type};base64,${res.image_base64}`;
      const size = { width: res.page_width, height: res.page_height };
      cachedImageRef.current = { url, size };
      setPageImageUrl(url);
      setPageSize(size);
      setLoading(false);
      return true;
    }

    async function tryBlobRender(blob: Blob) {
      const pdf = await loadPdfFromBlob(blob);
      try {
        if (generation !== loadGenerationRef.current) return false;
        return await renderFromPdf(pdf);
      } finally {
        await pdf.destroy();
      }
    }

    async function tryTemplateRender() {
      const res = await api.formatosGetTemplate(formatId);
      if (generation !== loadGenerationRef.current) return false;
      const pdf = await loadPdfFromBase64(res.pdf_base64);
      try {
        if (generation !== loadGenerationRef.current) return false;
        return await renderFromPdf(pdf);
      } finally {
        await pdf.destroy();
      }
    }

    async function loadPreview() {
      let lastError: Error | null = null;

      try {
        if (await withMappingLoadTimeout(tryBackendRender())) return;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error('No se pudo renderizar el template.');
        if (isStaleBackendError(err)) {
          if (generation !== loadGenerationRef.current) return;
          setLoading(false);
          setError(formatMappingLoadError(err));
          return;
        }
      }

      if (generation !== loadGenerationRef.current) return;
      setStage('template');

      const blobFallback = previewBlobRef.current;
      if (blobFallback) {
        try {
          if (await withMappingLoadTimeout(tryBlobRender(blobFallback))) return;
        } catch (err) {
          lastError = err instanceof Error ? err : new Error('No se pudo renderizar la vista previa.');
        }
      }

      try {
        if (await withMappingLoadTimeout(tryTemplateRender())) return;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error('No se pudo cargar el template.');
      }

      if (generation !== loadGenerationRef.current) return;
      setLoading(false);
      setError(formatMappingLoadError(lastError));
    }

    loadPreview().catch((err) => {
      if (generation !== loadGenerationRef.current) return;
      setLoading(false);
      setError(formatMappingLoadError(err));
    });

    return () => { loadGenerationRef.current += 1; };
  }, [requestedWidth, formatId, pageNum, renderKey]);

  const handleMappingRectChange = (partial: Pick<VisualMapping, 'x' | 'y' | 'width' | 'height'>) => {
    onChange({ ...mapping, ...partial });
  };

  if (error) {
    return (
      <div ref={containerRef} className="flex h-full flex-col items-center justify-center gap-4 px-8">
        <AlertCircle size={24} className="text-[var(--accent-text)] opacity-70" />
        <p className="max-w-[320px] text-center text-xs text-[var(--text-muted)]" style={{ fontFamily: 'var(--app-code-font)' }}>
          {error}
        </p>
        <Button variant="none" size="none"
          onClick={() => {
            cachedImageRef.current = null;
            setRenderKey((value) => value + 1);
          }}
          className="inline-flex items-center gap-2 rounded-md border border-[var(--border-subtle)] px-4 py-2 text-2xs tracking-eyebrow text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
          style={{ fontFamily: 'var(--app-code-font)' }}
        >
          <RefreshCw size={12} />
          Reintentar
        </Button>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative z-[1] h-full w-full overflow-auto" style={{ containerType: 'inline-size', scrollbarWidth: 'thin', scrollbarColor: 'var(--scrollbar-thumb) transparent' }}>
      <div className="flex min-w-full w-max flex-col items-center px-4 py-6">
        {loading && !pageImageUrl ? (
          <div className="flex items-center gap-2 py-16 text-[var(--text-muted)]">
            <Loader2 size={16} className="animate-spin text-[var(--accent-text)]" />
            <span className="text-2xs tracking-eyebrow" style={{ fontFamily: 'var(--app-code-font)' }}>
              {stage === 'rendering' ? 'renderizando página…' : 'cargando template…'}
            </span>
          </div>
        ) : null}
        {pageImageUrl && pageSize ? (
          <div
            className="relative mx-auto rounded-xl bg-paper shadow-lg"
            style={{ width: pageWidthCss(zoom) }}
          >
            <div className="relative">
              <img
                ref={imageRef}
                data-mapping-page-image
                src={pageImageUrl}
                alt={`Template página ${pageNum}`}
                className="block h-auto w-full select-none rounded-lg"
                draggable={false}
              />
              <MappingOverlay
                mapping={mapping}
                pageSize={pageSize}
                imageRef={imageRef}
                sampleNumber={sampleNumber}
                onChange={handleMappingRectChange}
              />
            </div>
            <div
              className="pointer-events-none absolute bottom-3 right-3 rounded-sm border border-[color:color-mix(in_srgb,var(--accent-primary)_25%,transparent)] px-2 py-1"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--bg-base) 80%, transparent)',
                fontFamily: 'var(--app-code-font)',
              }}
            >
              <span className="text-2xs text-[var(--text-muted)]">Pág. </span>
              <span className="text-2xs font-medium tracking-eyebrow text-[var(--accent-text)]">{pageNum}</span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
