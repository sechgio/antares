import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, FileDown, RefreshCw } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { CONTENT_GUTTER, MAX_PREVIEW_PAGES, pad, pageWidthCss } from "./formatHelpers";
import { ensurePdfJs } from "../../lib/pdfjs";
import Button from "@/components/ui/Button";

// Upper bound on pixels per rendered page (≈ A4 at 4.9x) so high zoom stays
// sharp without allocating huge canvases.
const MAX_RENDER_PIXELS = 12_000_000;
const DPR_CAP = 1.5;
// Pages within one viewport above or below the visible area render ahead of time.
const PREFETCH_MARGIN = "100% 0px";
// Re-render only once zoom or panel width has settled, and only when the page
// would otherwise be drawn noticeably blurrier than the screen can show.
const RETARGET_DELAY_MS = 250;
const UPSCALE_TOLERANCE = 0.9;

interface PageSlot {
  pageNum: number;
  number: number;
  width: number;
  height: number;
  url: string | null;
}

type RenderTask = { cancel: () => void };

async function renderPageToBlobUrl(
  pdf: PDFDocumentProxy,
  pageNum: number,
  scale: number,
  onTask: (task: RenderTask) => void,
): Promise<string> {
  const page = await pdf.getPage(pageNum);
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement("canvas");
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, viewport.width, viewport.height);
  const renderTask = page.render({ canvasContext: ctx, viewport });
  onTask(renderTask);
  await renderTask.promise;

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.88),
  );
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error("No se pudo codificar la página");

  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  await img.decode?.().catch(() => {});
  return url;
}

function RenderProgress({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2.5 text-[var(--text-muted)]">
      <RefreshCw
        size={12}
        className="animate-spin text-[var(--accent-text)] flex-shrink-0"
      />
      <span
        className="text-2xs tracking-eyebrow tabular-nums"
        style={{ fontFamily: 'var(--app-code-font)' }}
      >
        {label}
      </span>
    </div>
  );
}

const PdfPage = memo(function PdfPage({
  slot,
  zoom,
  padLen,
  registerNode,
}: {
  slot: PageSlot;
  zoom: number;
  padLen: number;
  registerNode: (pageNum: number, node: HTMLElement | null) => void;
}) {
  const { pageNum } = slot;
  const ref = useCallback(
    (node: HTMLDivElement | null) => registerNode(pageNum, node),
    [registerNode, pageNum],
  );
  return (
    <div
      ref={ref}
      data-page={pageNum}
      className="relative mx-auto bg-paper rounded-xl shadow-lg"
      style={{ width: pageWidthCss(zoom) }}
    >
      {slot.url ? (
        <img
          src={slot.url}
          alt={`Página ${pageNum}`}
          width={slot.width}
          height={slot.height}
          className="w-full h-auto rounded-lg block"
          draggable={false}
          decoding="async"
          style={{ aspectRatio: `${slot.width} / ${slot.height}` }}
        />
      ) : (
        <div
          className="w-full"
          style={{ aspectRatio: `${slot.width} / ${slot.height}` }}
        />
      )}
      <div
        className="absolute bottom-3 right-3 flex items-center gap-1.5 border border-[color:color-mix(in_srgb,var(--accent-primary)_25%,transparent)] rounded-sm px-2 py-1"
        style={{
          fontFamily: 'var(--app-code-font)',
          backgroundColor:
            "color-mix(in srgb, var(--bg-base) 80%, transparent)",
        }}
      >
        <span className="text-2xs text-[var(--text-muted)]">N°</span>
        <span className="text-2xs font-medium text-[var(--accent-text)] tracking-eyebrow">
          {pad(slot.number, padLen)}
        </span>
      </div>
    </div>
  );
});

export default function PdfMultiViewer({
  blob,
  desde,
  total,
  padLen,
  zoom,
}: {
  blob: Blob | null;
  desde: number;
  total: number;
  padLen: number;
  zoom: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState<PageSlot[]>([]);
  const [renderingPage, setRenderingPage] = useState(0);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [renderKey, setRenderKey] = useState(0);
  const desdeRef = useRef(desde);
  desdeRef.current = desde;
  // Zoom re-lays out every page; deferring it keeps the slider responsive.
  const deferredZoom = useDeferredValue(zoom);

  const nodesRef = useRef(new Map<number, HTMLElement>());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const wantedRef = useRef(new Set<number>());
  const pumpRef = useRef<() => void>(() => {});
  const zoomRef = useRef(deferredZoom);
  zoomRef.current = deferredZoom;
  const contentWidthRef = useRef(0);
  const prevZoomRef = useRef(deferredZoom);

  // Keep the point at the center of the viewport in place while zooming.
  useLayoutEffect(() => {
    const prev = prevZoomRef.current;
    prevZoomRef.current = deferredZoom;
    const root = containerRef.current;
    if (!root || prev === deferredZoom) return;
    const ratio = deferredZoom / prev;
    const halfH = root.clientHeight / 2;
    const halfW = root.clientWidth / 2;
    root.scrollTop = (root.scrollTop + halfH) * ratio - halfH;
    root.scrollLeft = (root.scrollLeft + halfW) * ratio - halfW;
  }, [deferredZoom]);
  const retargetTimerRef = useRef(0);

  const scheduleRetarget = useCallback(() => {
    window.clearTimeout(retargetTimerRef.current);
    retargetTimerRef.current = window.setTimeout(() => pumpRef.current(), RETARGET_DELAY_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(retargetTimerRef.current), []);
  useEffect(scheduleRetarget, [deferredZoom, scheduleRetarget]);

  const liveUrlsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const next = new Set<string>();
    for (const slot of slots) if (slot.url) next.add(slot.url);
    for (const url of liveUrlsRef.current) {
      if (!next.has(url)) URL.revokeObjectURL(url);
    }
    liveUrlsRef.current = next;
  }, [slots]);
  useEffect(
    () => () => {
      for (const url of liveUrlsRef.current) URL.revokeObjectURL(url);
      liveUrlsRef.current = new Set();
    },
    [],
  );

  const registerNode = useCallback((pageNum: number, node: HTMLElement | null) => {
    const prev = nodesRef.current.get(pageNum);
    if (prev) observerRef.current?.unobserve(prev);
    if (node) {
      nodesRef.current.set(pageNum, node);
      observerRef.current?.observe(node);
    } else {
      nodesRef.current.delete(pageNum);
      wantedRef.current.delete(pageNum);
    }
  }, []);

  const showingError = renderError !== null && blob !== null;
  useEffect(() => {
    const root = containerRef.current;
    if (showingError || !root || typeof IntersectionObserver === "undefined") {
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pageNum = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) wantedRef.current.add(pageNum);
          else wantedRef.current.delete(pageNum);
        }
        pumpRef.current();
      },
      { root, rootMargin: PREFETCH_MARGIN },
    );
    observerRef.current = observer;
    for (const node of nodesRef.current.values()) observer.observe(node);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [showingError]);

  useEffect(() => {
    const root = containerRef.current;
    if (showingError || !root) return undefined;
    const measure = () => {
      const next = Math.max(root.clientWidth - CONTENT_GUTTER, 200);
      if (next === contentWidthRef.current) return;
      contentWidthRef.current = next;
      scheduleRetarget();
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [showingError, scheduleRetarget]);

  useEffect(() => {
    if (!blob) {
      setSlots([]);
      setRenderingPage(0);
      setRenderError(null);
      return;
    }
    let cancelled = false;
    let pdf: PDFDocumentProxy | null = null;
    let numPages = 0;
    let busy = false;
    let rafId = 0;
    let resolveFrame: (() => void) | null = null;
    let activeTask: RenderTask | null = null;
    // Scale each page was last rendered at; a page re-renders when the current
    // zoom and panel width need noticeably more pixels than it has.
    const renderedScale = new Map<number, number>();
    let pageSizes: Array<{ width: number; height: number }> = [];
    const firstNumber = desdeRef.current;
    const tracksVisibility = typeof IntersectionObserver !== "undefined";
    const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    setRenderError(null);

    const fail = (e: unknown) => {
      if (cancelled || (e as { name?: string })?.name === "RenderingCancelledException") return;
      console.warn("render error", e);
      setRenderError("No se pudo renderizar. Intenta reintentar o descargar el PDF.");
    };

    const nextFrame = () =>
      new Promise<void>((resolve) => {
        resolveFrame = resolve;
        rafId = requestAnimationFrame(() => {
          resolveFrame = null;
          resolve();
        });
      });

    const targetScale = (pageNum: number) => {
      const { width, height } = pageSizes[pageNum - 1];
      const cssWidth = contentWidthRef.current * (zoomRef.current / 100);
      return Math.min((cssWidth * dpr) / width, Math.sqrt(MAX_RENDER_PIXELS / (width * height)));
    };

    const pickNext = (): number | null => {
      for (let i = 1; i <= numPages; i++) {
        if (tracksVisibility && !wantedRef.current.has(i)) continue;
        const current = renderedScale.get(i);
        if (current === undefined || current < targetScale(i) * UPSCALE_TOLERANCE) return i;
      }
      return null;
    };

    const pump = async () => {
      if (busy || !pdf || cancelled) return;
      busy = true;
      try {
        for (let next = pickNext(); next !== null && !cancelled; next = pickNext()) {
          const pageNum = next;
          const scale = targetScale(pageNum);
          // Sharpening a page that already shows an image happens silently.
          setRenderingPage(renderedScale.has(pageNum) ? 0 : pageNum);
          await nextFrame();
          if (cancelled) break;
          const url = await renderPageToBlobUrl(pdf, pageNum, scale, (task) => {
            activeTask = task;
          });
          activeTask = null;
          if (cancelled) {
            URL.revokeObjectURL(url);
            break;
          }
          renderedScale.set(pageNum, scale);
          setSlots((prev) =>
            prev.map((slot) => (slot.pageNum === pageNum ? { ...slot, url } : slot)),
          );
        }
      } catch (e) {
        fail(e);
      } finally {
        busy = false;
        if (!cancelled) setRenderingPage(0);
      }
    };
    pumpRef.current = () => void pump();

    async function load() {
      const pdfjs = await ensurePdfJs();
      const ab = await blob!.arrayBuffer();
      if (cancelled) return;
      const doc = await pdfjs.getDocument({ data: new Uint8Array(ab) }).promise;
      if (cancelled) {
        await doc.destroy();
        return;
      }
      pdf = doc;
      numPages = doc.numPages;
      const sizes = await Promise.all(
        Array.from({ length: numPages }, async (_, idx) => {
          const viewport = (await doc.getPage(idx + 1)).getViewport({ scale: 1 });
          return { width: viewport.width, height: viewport.height };
        }),
      );
      if (cancelled) return;
      pageSizes = sizes;
      if (contentWidthRef.current === 0) {
        contentWidthRef.current = Math.max(
          (containerRef.current?.clientWidth ?? 1100) - CONTENT_GUTTER,
          200,
        );
      }
      // Visible pages keep the previous image until their replacement is ready;
      // off-screen ones drop to a blank page so stale numbers never scroll into view.
      setSlots((prev) =>
        sizes.map((size, idx) => {
          const pageNum = idx + 1;
          const previous = prev[idx];
          const keep = previous?.url && wantedRef.current.has(pageNum);
          return { pageNum, number: firstNumber + idx, ...size, url: keep ? previous.url : null };
        }),
      );
      void pump();
    }

    load().catch(fail);

    return () => {
      cancelled = true;
      pumpRef.current = () => {};
      activeTask?.cancel();
      cancelAnimationFrame(rafId);
      resolveFrame?.();
      void pdf?.destroy();
    };
  }, [blob, renderKey]);

  const isCapped = total > MAX_PREVIEW_PAGES;

  if (showingError && blob) {
    return (
      <div
        ref={containerRef}
        className="w-full h-full flex flex-col items-center justify-center gap-5 px-8"
      >
        <div className="w-16 h-16 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-center">
          <AlertCircle
            size={32}
            className="text-[var(--accent-text)] opacity-60"
          />
        </div>
        <div className="text-center space-y-1.5">
          <p className="text-sm font-medium text-[var(--text-primary)]">
            No se pudo renderizar la vista previa
          </p>
          <p
            className="text-2xs text-[var(--text-muted)] max-w-[280px] leading-relaxed"
            style={{ fontFamily: 'var(--app-code-font)' }}
          >
            {renderError}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="none"
            size="none"
            onClick={() => setRenderKey((value) => value + 1)}
            className="flex items-center gap-1.5 bg-[color:color-mix(in_srgb,var(--accent-primary)_10%,transparent)] hover:bg-[color:color-mix(in_srgb,var(--accent-primary)_20%,transparent)] border border-[color:color-mix(in_srgb,var(--accent-primary)_30%,transparent)] text-[var(--accent-text)] rounded-md px-4 py-2 text-2xs tracking-eyebrow transition-colors"
            style={{ fontFamily: 'var(--app-code-font)' }}
          >
            <RefreshCw size={12} />
            Reintentar
          </Button>
          <Button
            variant="none"
            size="none"
            onClick={() => {
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = "preview.pdf";
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 5000);
            }}
            className="flex items-center gap-1.5 bg-[var(--bg-elevated)] hover:bg-[var(--bg-input)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-md px-4 py-2 text-2xs tracking-eyebrow transition-colors"
            style={{ fontFamily: 'var(--app-code-font)' }}
          >
            <FileDown size={12} />
            Descargar PDF
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full">
      <div
        ref={containerRef}
        className="w-full h-full overflow-auto"
        style={{
          containerType: "inline-size",
          scrollbarWidth: "thin",
          scrollbarColor: "var(--scrollbar-thumb) transparent",
        }}
      >
        <div className="min-w-full w-max min-h-full px-4 pt-2 pb-6 space-y-6 flex flex-col items-center">
          {slots.map((slot) => (
            <PdfPage
              key={slot.pageNum}
              slot={slot}
              zoom={deferredZoom}
              padLen={padLen}
              registerNode={registerNode}
            />
          ))}
          {slots.length === 0 && blob && (
            <div className="py-4">
              <RenderProgress label="cargando vista previa…" />
            </div>
          )}
          {isCapped && slots.length > 0 && (
            <div className="w-full border border-[color:color-mix(in_srgb,var(--accent-primary)_10%,transparent)] bg-[var(--accent-primary)]/[0.03] rounded-md px-4 py-3 text-center">
              <p
                className="text-2xs text-[var(--accent-text)] tracking-eyebrow"
                style={{ fontFamily: 'var(--app-code-font)' }}
              >
                vista previa: {MAX_PREVIEW_PAGES} de {total} páginas
              </p>
            </div>
          )}
          <div className="h-2" />
        </div>
      </div>
      {renderingPage > 0 && slots.length > 0 && (
        <div
          className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-sm border border-[var(--border-subtle)] px-3 py-1.5 shadow-sm"
          style={{
            backgroundColor:
              "color-mix(in srgb, var(--bg-base) 90%, transparent)",
          }}
        >
          <RenderProgress label={`renderizando pág. ${renderingPage}…`} />
        </div>
      )}
    </div>
  );
}
