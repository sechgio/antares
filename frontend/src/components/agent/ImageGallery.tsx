import { useEffect, useId, useRef, useState } from 'react';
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
  if (!fullSize) return 'size-full object-cover object-top';
  return zoom ? 'w-[200%] max-w-none' : 'size-full object-contain';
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

export default function ImageGallery({ artifact, sessionId, onRefresh }: { artifact: AgentImageArtifact; sessionId: string; onRefresh: () => void }) {
  const { addToast } = useToast();
  const titleId = useId();
  const [selected, setSelected] = useState<number | null>(null);
  const [zoom, setZoom] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveRequest, setSaveRequest] = useState<{ index: number; id: string } | null>(null);
  const file = selected === null ? null : artifact.files[selected];
  const open = (index: number) => { setSelected(index); setZoom(false); };
  const sectionRef = useRef<HTMLElement>(null);
  const [nearViewport, setNearViewport] = useState(false);

  useEffect(() => {
    const section = sectionRef.current;
    if (!section || nearViewport) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNearViewport(true);
    }, { rootMargin: '400px 0px' });
    observer.observe(section);
    return () => observer.disconnect();
  }, [nearViewport]);

  useEffect(() => {
    if (selected === null) return;
    for (const index of [selected + 1, selected - 1]) {
      const item = artifact.files[index];
      if (item) loadPreview({ sessionId, artifactId: artifact.id, fileIndex: index, file: item, fullSize: true }).catch(() => console.warn('Falló la precarga de la imagen de la galería.'));
    }
  }, [selected, sessionId, artifact]);

  const save = async (index: number) => {
    if (saving) return;
    const item = artifact.files[index];
    if (!item) return;
    const request = saveRequest?.index === index ? saveRequest : { index, id: crypto.randomUUID() };
    setSaving(true);
    setSaveRequest(request);
    try {
      const result = await agentApi.agentArtifactAction({ session_id: sessionId, artifact_id: artifact.id,
        file_index: index, sha256: item.sha256, action: 'save', request_id: request.id });
      setSaveRequest(null);
      if (result.approval) addToast({ message: 'Revisa el guardado y apruébalo en el chat', type: 'info' });
      onRefresh();
    } catch (err) { addToast({ message: errorMessage(err, 'No se pudo guardar la imagen'), type: 'error' }); }
    finally { setSaving(false); }
  };

  return <section ref={sectionRef} aria-label="Imágenes generadas" className="py-1">
    <div className="flex snap-x gap-2 overflow-x-auto pb-1">
      {artifact.files.map((item, index) => <figure key={item.sha256 + index} className="group relative shrink-0 snap-start">
        <button type="button" aria-label={`Ampliar ${item.title}`} title={item.title} onClick={() => open(index)}
          className="flex h-40 w-28 items-center justify-center overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]">
          <ImagePreview sessionId={sessionId} artifactId={artifact.id} fileIndex={index} file={item} enabled={nearViewport} />
        </button>
        <Button size="none" variant="secondary" aria-label={`Descargar ${item.title}`} title={`Descargar ${item.title}`}
          className="absolute right-1 top-1 size-7 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100"
          disabled={saving} onClick={() => void save(index)}><Download size={14} aria-hidden="true" /></Button>
      </figure>)}
    </div>
    {selected !== null && file && <DialogSurface portal shadow={false} labelledBy={titleId} onClose={() => setSelected(null)} className="max-w-6xl overflow-hidden p-0">
      <div onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' && selected > 0) { event.preventDefault(); open(selected - 1); }
        if (event.key === 'ArrowRight' && selected + 1 < artifact.files.length) { event.preventDefault(); open(selected + 1); }
      }}>
        <div className="flex min-w-0 flex-wrap items-center gap-2 px-4 py-2.5">
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-base font-medium">{file.title}</h2>
          <span className="text-sm text-[var(--text-muted)]">{selected + 1} / {artifact.files.length}</span>
          <Button size="sm" variant="ghost" aria-label="Imagen anterior" disabled={selected === 0} onClick={() => open(selected - 1)}><ChevronLeft size={16} /></Button>
          <Button size="sm" variant="ghost" aria-label="Imagen siguiente" disabled={selected + 1 === artifact.files.length} onClick={() => open(selected + 1)}><ChevronRight size={16} /></Button>
          <Button size="sm" variant="ghost" aria-label={zoom ? 'Ajustar imagen' : 'Ampliar imagen'} aria-pressed={zoom} onClick={() => setZoom((value) => !value)}>
            {zoom ? <ZoomOut size={16} /> : <ZoomIn size={16} />}
          </Button>
          <Button size="sm" variant="ghost" aria-label="Descargar imagen" disabled={saving} onClick={() => void save(selected)}><Download size={16} /></Button>
          <Button size="sm" variant="ghost" aria-label="Cerrar imagen" onClick={() => setSelected(null)}><X size={16} /></Button>
        </div>
        <div className={`flex h-[75vh] overflow-auto ${zoom ? 'items-start' : 'items-center justify-center'}`}>
          <ImagePreview sessionId={sessionId}
            artifactId={artifact.id} fileIndex={selected} file={file} fullSize zoom={zoom} />
        </div>
      </div>
    </DialogSurface>}
  </section>;
}
