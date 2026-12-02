import { useEffect, useId, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from 'lucide-react';
import { agentApi, type AgentImageArtifact } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';

type ImageFile = AgentImageArtifact['files'][number];
type PreviewRequest = { sessionId: string; artifactId: string; fileIndex: number; file: ImageFile; fullSize: boolean };
type CachedPreview = { promise: Promise<string>; src?: string };

const PREVIEW_CACHE_LIMIT = 32;
const previewCache = new Map<string, CachedPreview>();

export function _resetImagePreviewCache() { previewCache.clear(); }

const previewKey = ({ sessionId, artifactId, fileIndex, file, fullSize }: PreviewRequest) =>
  `${sessionId}:${artifactId}:${fileIndex}:${file.sha256}:${fullSize ? 'full' : 'thumb'}`;

function readyPreview(request: PreviewRequest) {
  return previewCache.get(previewKey(request))?.src;
}

function loadPreview(request: PreviewRequest): Promise<string> {
  const key = previewKey(request);
  const hit = previewCache.get(key);
  if (hit) {
    previewCache.delete(key);
    previewCache.set(key, hit);
    return hit.promise;
  }
  const { sessionId, artifactId, fileIndex, file, fullSize } = request;
  const entry: CachedPreview = { promise: agentApi.agentArtifactAction({ session_id: sessionId, artifact_id: artifactId,
    file_index: fileIndex, sha256: file.sha256, action: 'preview', full_size: fullSize }).then(async (result) => {
    if (!result.png_base64 || result.sha256 !== file.sha256) throw new Error('La imagen recibida no coincide con el resultado');
    const src = `data:image/png;base64,${result.png_base64}`;
    const image = new Image();
    image.src = src;
    await image.decode?.().catch(() => {});
    entry.src = src;
    return src;
  }) };
  entry.promise.catch(() => { if (previewCache.get(key) === entry) previewCache.delete(key); });
  previewCache.set(key, entry);
  for (const oldest of previewCache.keys()) {
    if (previewCache.size <= PREVIEW_CACHE_LIMIT) break;
    previewCache.delete(oldest);
  }
  return entry.promise;
}

function ImagePreview({ sessionId, artifactId, fileIndex, file, fullSize = false, zoom = false }: {
  sessionId: string; artifactId: string; fileIndex: number; file: ImageFile; fullSize?: boolean; zoom?: boolean;
}) {
  const request: PreviewRequest = { sessionId, artifactId, fileIndex, file, fullSize };
  const key = previewKey(request);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [, setLoadedKey] = useState('');
  const [retry, setRetry] = useState(0);
  const src = readyPreview(request);
  useEffect(() => {
    let cancelled = false;
    setFailure(null);
    loadPreview({ sessionId, artifactId, fileIndex, file, fullSize }).then(
      () => { if (!cancelled) setLoadedKey(key); },
      (err: unknown) => { if (!cancelled) setFailure({ key, message: errorMessage(err, 'No se pudo cargar la imagen') }); },
    );
    return () => { cancelled = true; };
  }, [key, retry]);

  const note = fullSize ? 'm-auto block p-4 text-sm text-[var(--text-muted)]' : 'line-clamp-5 block p-2 text-center text-xs text-[var(--text-muted)]';
  if (failure?.key === key) return <span className={note}>
    <span role="alert">{failure.message}</span>
    {fullSize && <Button size="sm" variant="ghost" onClick={() => setRetry((value) => value + 1)}>Reintentar</Button>}
  </span>;
  const placeholder = src ?? (fullSize ? readyPreview({ ...request, fullSize: false }) : undefined);
  if (!placeholder) return <span role="status" className={note}>Cargando imagen…</span>;
  return <img src={placeholder} alt={file.title} draggable={false} aria-busy={!src || undefined}
    onError={() => setFailure({ key, message: 'No se pudo mostrar la imagen' })}
    className={fullSize ? zoom ? 'w-[200%] max-w-none' : 'size-full object-contain' : 'size-full object-cover object-top'} />;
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

  useEffect(() => {
    if (selected === null) return;
    for (const index of [selected + 1, selected - 1]) {
      const item = artifact.files[index];
      if (item) loadPreview({ sessionId, artifactId: artifact.id, fileIndex: index, file: item, fullSize: true }).catch(() => {});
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

  return <section aria-label="Imágenes generadas" className="py-1">
    <div className="flex snap-x gap-2 overflow-x-auto pb-1">
      {artifact.files.map((item, index) => <figure key={item.sha256 + index} className="group relative shrink-0 snap-start">
        <button type="button" aria-label={`Ampliar ${item.title}`} title={item.title} onClick={() => open(index)}
          className="flex h-40 w-28 items-center justify-center overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]">
          <ImagePreview sessionId={sessionId} artifactId={artifact.id} fileIndex={index} file={item} />
        </button>
        <Button size="none" variant="secondary" aria-label={`Descargar ${item.title}`} title={`Descargar ${item.title}`}
          className="absolute right-1 top-1 size-7 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
          disabled={saving} onClick={() => void save(index)}><Download size={14} aria-hidden="true" /></Button>
      </figure>)}
    </div>
    {selected !== null && file && <DialogSurface portal labelledBy={titleId} onClose={() => setSelected(null)} className="max-w-6xl p-3">
      <div onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' && selected > 0) { event.preventDefault(); open(selected - 1); }
        if (event.key === 'ArrowRight' && selected + 1 < artifact.files.length) { event.preventDefault(); open(selected + 1); }
      }}>
        <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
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
        <div className={`flex h-[75vh] overflow-auto rounded-lg bg-[var(--bg-elevated)] ${zoom ? 'items-start' : 'items-center justify-center'}`}>
          <ImagePreview sessionId={sessionId}
            artifactId={artifact.id} fileIndex={selected} file={file} fullSize zoom={zoom} />
        </div>
      </div>
    </DialogSurface>}
  </section>;
}
