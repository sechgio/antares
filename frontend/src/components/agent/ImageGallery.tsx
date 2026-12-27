import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from 'lucide-react';
import { agentApi, type AgentImageArtifact } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import { loadPreview, previewKey, readyPreview, type PreviewRequest } from './imagePreviewCache';

type ImageFile = AgentImageArtifact['files'][number];

function usePreviewImage(request: PreviewRequest, enabled: boolean) {
  const key = previewKey(request);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; src: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const src = loaded?.key === key ? loaded.src : readyPreview(request);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setError(null);
    loadPreview(request).then(
      (loadedSrc) => { if (!cancelled) setLoaded({ key, src: loadedSrc }); },
      (err: unknown) => { if (!cancelled) setError({ key, message: errorMessage(err, 'No se pudo cargar la imagen') }); },
    );
    return () => { cancelled = true; };
  }, [key, retry, enabled]);
  return {
    src,
    placeholder: src ?? (request.fullSize ? readyPreview({ ...request, fullSize: false }) : undefined),
    error: error?.key === key ? error.message : null,
    retry: () => setRetry((value) => value + 1),
    onError: () => setError({ key, message: 'No se pudo mostrar la imagen' }),
  };
}

function imageFit(fullSize: boolean, zoom: boolean) {
  if (!fullSize) return 'size-full object-contain';
  return zoom ? 'w-[200%] max-w-none shrink-0' : 'size-full object-contain';
}

function PreviewNotice({ error, fullSize, enabled, retry }: {
  error: string | null; fullSize: boolean; enabled: boolean; retry: () => void;
}) {
  const note = fullSize ? 'm-auto block p-4 text-sm text-[var(--text-muted)]' : 'line-clamp-5 block p-2 text-center text-xs text-[var(--text-muted)]';
  if (error !== null) return <span className={note}>
    <span role="alert">{error}</span>
    {fullSize && <Button size="sm" variant="ghost" onClick={retry}>Reintentar</Button>}
  </span>;
  return enabled ? <span role="status" className={note}>Cargando imagen…</span> : null;
}

function ImagePreview({ sessionId, artifactId, fileIndex, file, fullSize = false, zoom = false, enabled = true }: {
  sessionId: string; artifactId: string; fileIndex: number; file: ImageFile; fullSize?: boolean; zoom?: boolean; enabled?: boolean;
}) {
  const preview = usePreviewImage({ sessionId, artifactId, fileIndex, file, fullSize }, enabled);
  if (preview.error !== null || !preview.placeholder)
    return <PreviewNotice error={preview.error} fullSize={fullSize} enabled={enabled} retry={preview.retry} />;
  return <img src={preview.placeholder} alt={file.title} draggable={false} aria-busy={!preview.src || undefined}
    onError={preview.onError} className={imageFit(fullSize, zoom)} />;
}

function ImageStage({ stageRef, selected, zoom, multiple, hasPrevious, hasNext, move }: {
  stageRef: React.RefObject<HTMLDivElement | null>;
  selected: PreviewRequest;
  zoom: boolean;
  multiple: boolean;
  hasPrevious: boolean;
  hasNext: boolean;
  move: (step: number) => void;
}) {
  const { sessionId, artifactId, fileIndex, file } = selected;
  return (
    <div className="agent-image-viewer-body" data-multiple={multiple || undefined}>
      {multiple && <Button size="none" variant="secondary" className="agent-image-viewer-arrow" aria-label="Imagen anterior"
        title="Imagen anterior (←)" aria-disabled={!hasPrevious} onClick={() => move(-1)}><ChevronLeft size={19} aria-hidden="true" /></Button>}
      <div ref={stageRef} className={`flex min-h-0 min-w-0 overflow-auto ${zoom ? 'items-start' : 'items-center justify-center'}`}>
        <ImagePreview sessionId={sessionId} artifactId={artifactId} fileIndex={fileIndex} file={file} fullSize zoom={zoom} />
      </div>
      {multiple && <Button size="none" variant="secondary" className="agent-image-viewer-arrow" aria-label="Imagen siguiente"
        title="Imagen siguiente (→)" aria-disabled={!hasNext} onClick={() => move(1)}><ChevronRight size={19} aria-hidden="true" /></Button>}
    </div>
  );
}

export default function ImageGallery({ artifacts, sessionId, onRefresh }: { artifacts: AgentImageArtifact[]; sessionId: string; onRefresh: () => void }) {
  const { addToast } = useToast();
  const titleId = useId();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveRequest, setSaveRequest] = useState<{ key: string; id: string } | null>(null);
  const galleryRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const groups = useMemo(() => artifacts.map((artifact) => ({
    id: artifact.id,
    entries: artifact.files.map((file, fileIndex) => {
      const request = { sessionId, artifactId: artifact.id, fileIndex, file, fullSize: false };
      return { ...request, key: previewKey(request) };
    }),
  })), [artifacts, sessionId]);
  const images = groups.flatMap((group) => group.entries);
  const index = images.findIndex(({ key }) => key === selectedKey);
  const selected = images[index];
  const multiple = images.length > 1;
  const zoomLabel = zoom ? 'Ajustar imagen' : 'Ampliar imagen';
  const close = () => setSelectedKey(null);
  const open = (key: string) => { setSelectedKey(key); setZoom(false); };
  const move = (step: number) => {
    const next = images[index + step];
    if (next) open(next.key);
  };

  useEffect(() => {
    const section = galleryRef.current;
    if (!section || nearViewport) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNearViewport(true);
    }, { rootMargin: '400px 0px' });
    observer.observe(section);
    return () => observer.disconnect();
  }, [nearViewport]);

  const previous = images[index - 1];
  const next = index < 0 ? undefined : images[index + 1];
  useEffect(() => {
    for (const item of [next, previous]) {
      if (item) loadPreview({ ...item, fullSize: true }).catch(() => console.warn('Falló la precarga de la imagen de la galería.'));
    }
  }, [next, previous]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (stage) {
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
    }
    const rail = railRef.current;
    const current = rail?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!rail || !current) return;
    const left = current.offsetLeft - 4;
    const right = current.offsetLeft + current.offsetWidth + 4;
    if (left < rail.scrollLeft) rail.scrollLeft = left;
    else if (right > rail.scrollLeft + rail.clientWidth) rail.scrollLeft = right - rail.clientWidth;
  }, [selectedKey]);

  const save = async (item: (typeof images)[number]) => {
    if (saving) return;
    const request = saveRequest?.key === item.key ? saveRequest : { key: item.key, id: crypto.randomUUID() };
    setSaving(true);
    setSaveRequest(request);
    try {
      const result = await agentApi.agentArtifactAction({ session_id: sessionId, artifact_id: item.artifactId,
        file_index: item.fileIndex, sha256: item.file.sha256, action: 'save', request_id: request.id });
      setSaveRequest(null);
      if (result.approval) addToast({ message: 'Revisa el guardado y apruébalo en el chat', type: 'info' });
      onRefresh();
    } catch (err) { addToast({ message: errorMessage(err, 'No se pudo guardar la imagen'), type: 'error' }); }
    finally { setSaving(false); }
  };

  return <>
    <div ref={galleryRef} className="agent-image-run flex snap-x items-start gap-2 overflow-x-auto py-1">
      {groups.map((group) => <div key={group.id} id={`agent-artifact-${group.id}`} className="shrink-0 scroll-mt-4">
        <section aria-label="Imágenes generadas" className="flex items-start gap-2">
          {group.entries.map(({ key, file, ...request }) => <figure key={key} className="group relative shrink-0 snap-start">
            <button type="button" aria-label={`Ampliar ${file.title}`} title={file.title} onClick={() => open(key)}
              style={{ '--agent-image-ratio': file.width > 0 && file.height > 0 ? file.width / file.height : 0.7 } as CSSProperties}
              className="agent-image-tile flex items-center justify-center overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent-primary)] focus-visible:-outline-offset-2">
              <ImagePreview {...request} file={file} enabled={nearViewport} />
            </button>
            <Button size="none" variant="secondary" aria-label={`Descargar ${file.title}`} title={file.title}
              className="absolute right-1 top-1 size-7 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100"
              disabled={saving} onClick={() => void save({ ...request, key, file })}><Download size={14} aria-hidden="true" /></Button>
          </figure>)}
        </section>
      </div>)}
    </div>
    {selected && <DialogSurface portal labelledBy={titleId} onClose={close} className="agent-image-viewer max-w-[86rem] overflow-hidden p-0">
      <div className="agent-image-viewer-layout" onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' && previous) { event.preventDefault(); move(-1); }
        if (event.key === 'ArrowRight' && next) { event.preventDefault(); move(1); }
      }}>
        <div className="flex min-w-0 items-center gap-1 px-2 py-2 sm:px-4">
          <h2 id={titleId} title={selected.file.title} className="min-w-0 flex-1 truncate px-1 text-base font-medium">{selected.file.title}</h2>
          <Button size="none" variant="ghost" className="size-8 shrink-0" aria-label={zoomLabel}
            title={zoomLabel} aria-pressed={zoom} onClick={() => setZoom((value) => !value)}>
            {zoom ? <ZoomOut size={16} aria-hidden="true" /> : <ZoomIn size={16} aria-hidden="true" />}
          </Button>
          <Button size="none" variant="ghost" className="size-8 shrink-0" aria-label="Descargar imagen" title="Descargar imagen"
            disabled={saving} onClick={() => void save(selected)}><Download size={16} aria-hidden="true" /></Button>
          <Button size="none" variant="ghost" className="size-8 shrink-0" aria-label="Cerrar imagen" title="Cerrar imagen"
            onClick={close}><X size={16} aria-hidden="true" /></Button>
        </div>
        <ImageStage
          stageRef={stageRef}
          selected={selected}
          zoom={zoom}
          multiple={multiple}
          hasPrevious={!!previous}
          hasNext={!!next}
          move={move}
        />
        {multiple && (
          <div className="min-w-0 px-2 pb-2 pt-2">
            <p aria-live="polite" aria-atomic="true" className="text-center text-sm tabular-nums text-[var(--text-secondary)]">{index + 1} / {images.length}</p>
            <div ref={railRef} className="custom-scrollbar relative overflow-x-auto">
              <div className="mx-auto flex w-max gap-1.5 px-1 py-1.5" aria-label="Miniaturas de la galería" role="group">
                {images.map(({ key, ...item }, position) => (
                  <button key={key} type="button" aria-current={key === selectedKey || undefined}
                    className="agent-image-viewer-thumb" aria-label={`Ver imagen ${position + 1} de ${images.length}: ${item.file.title}`}
                    title={item.file.title} onClick={() => open(key)}>
                    <span className="grid size-full place-items-center" aria-hidden="true"><ImagePreview {...item} /></span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </DialogSurface>}
  </>;
}
