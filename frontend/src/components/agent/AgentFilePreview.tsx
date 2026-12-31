import { notifyFailure } from '../../utils/notifyFailure';
import { useEffect, useRef, useState, type CSSProperties, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { ChevronLeft, ChevronRight, FileText, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { agentApi, type AgentFilePreview as FilePreviewData, type AgentFilePreviewTarget } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import type { ArtifactPreviewTarget } from './filePreviewContext';
import Button from '../ui/Button';
import SpreadsheetGrid from './SpreadsheetGrid';

const WIDTH_KEY = 'agent.filePreview.width';
const MIN_WIDTH = 320;
const CHAT_MIN_WIDTH = 360;

function storedWidth(): number | null {
  try {
    const value = Number(localStorage.getItem(WIDTH_KEY));
    return value >= MIN_WIDTH ? value : null;
  } catch {
    console.warn('No se pudo leer el ancho de vista previa.');
    return null;
  }
}

function PreviewContent({ data, zoom }: { data: FilePreviewData; zoom: number }) {
  if (data.kind === 'spreadsheet') return null;
  if (data.kind === 'pdf' || data.kind === 'image') {
    return <img src={`data:image/png;base64,${data.png_base64}`} alt={data.kind === 'pdf' ? `Página ${data.page + 1} de ${data.name}` : data.name}
      className="mx-auto block h-auto max-w-none" style={{ width: `${zoom}%` }} />;
  }
  if (data.kind === 'document') {
    return <article aria-label="Contenido de Word" className="mx-auto max-w-3xl space-y-3 bg-[var(--bg-surface)] p-6 text-base leading-relaxed text-[var(--text-primary)]">
      {data.blocks.map((block, index) => block.kind === 'table'
        ? <table key={index} className="w-full border-collapse text-left"><tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c} className="whitespace-pre-wrap border border-[var(--border-medium)] p-2 align-top">{cell}</td>)}</tr>)}</tbody></table>
        : block.style === 'h1' ? <h1 key={index} className="text-xl font-semibold">{block.text}</h1>
          : block.style === 'h2' ? <h2 key={index} className="text-xl font-semibold">{block.text}</h2>
            : block.style === 'h3' ? <h3 key={index} className="text-lg font-semibold">{block.text}</h3>
              : <p key={index} className="whitespace-pre-wrap">{block.text || '\u00a0'}</p>)}
    </article>;
  }
  return <pre className="whitespace-pre-wrap break-words p-4 font-mono text-sm leading-relaxed text-[var(--text-primary)]">{data.text}</pre>;
}

function SheetTabs({ sheets, active, onSelect }: { sheets: string[]; active: number; onSelect: (index: number) => void }) {
  const activeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { activeRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [active]);
  return <div role="tablist" aria-label="Hojas de cálculo"
    className="flex shrink-0 overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1 [scrollbar-width:none]">
    {sheets.map((label, index) => <button key={index} ref={index === active ? activeRef : undefined} type="button" role="tab"
      aria-selected={index === active} onClick={() => onSelect(index)}
      className={`relative shrink-0 whitespace-nowrap px-3 py-1.5 text-sm transition-colors ${index === active
        ? 'bg-[var(--bg-base)] font-semibold text-[var(--accent-green)] after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-[var(--accent-green)]'
        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'}`}>{label}</button>)}
  </div>;
}

type PreviewState = { kind: 'loading' } | { kind: 'ready'; data: FilePreviewData } | { kind: 'error'; message: string };
type SelectedFile = Extract<AgentFilePreviewTarget, { kind: 'attachment' }>;
const previewSelections = new Map<string, SelectedFile>();

function PreviewResizer({ panelRef, width, setWidth }: {
  panelRef: RefObject<HTMLDivElement | null>;
  width: number | null;
  setWidth: (width: number | null) => void;
}) {
  const [drag, setDrag] = useState<{ pointerId: number; x: number; width: number } | null>(null);
  const resize = (value: number | null) => {
    const available = panelRef.current?.parentElement?.clientWidth ?? 0;
    const next = value === null ? null : Math.round(Math.max(MIN_WIDTH, Math.min(value, available ? available - CHAT_MIN_WIDTH : value)));
    setWidth(next);
    try {
      if (next === null) localStorage.removeItem(WIDTH_KEY); else localStorage.setItem(WIDTH_KEY, String(next));
    } catch { notifyFailure('No se pudo guardar el ancho de la vista previa.'); }
  };
  return <div role="separator" tabIndex={0} aria-label="Ancho de la vista previa" aria-orientation="vertical"
      aria-valuemin={MIN_WIDTH} aria-valuenow={width ?? undefined}
      title="Arrastra para cambiar el ancho · Doble clic para restablecer"
      className="agent-browser-resizer max-md:hidden" data-resizing={drag ? 'true' : undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ pointerId: event.pointerId, x: event.clientX, width: panelRef.current?.getBoundingClientRect().width ?? MIN_WIDTH });
      }}
      onPointerMove={(event) => { if (drag?.pointerId === event.pointerId) resize(drag.width + drag.x - event.clientX); }}
      onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)} onLostPointerCapture={() => setDrag(null)}
      onDoubleClick={() => resize(null)}
      onKeyDown={(event) => {
        const current = width ?? panelRef.current?.getBoundingClientRect().width ?? MIN_WIDTH;
        const next = { ArrowLeft: current + 24, ArrowRight: current - 24 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        resize(next);
      }} />;
}

function PreviewFooter({ data, page, setPage, zoom, setZoom, action }: {
  data: FilePreviewData | null;
  page: number;
  setPage: Dispatch<SetStateAction<number>>;
  zoom: number;
  setZoom: Dispatch<SetStateAction<number>>;
  action?: ReactNode;
}) {
  const pages = data?.kind === 'pdf' ? data.pages : 0;
  const raster = data?.kind === 'pdf' || data?.kind === 'image';
  return (data && data.kind !== 'spreadsheet' && (pages > 0 || raster || data.kind === 'document' || ('truncated' in data && data.truncated)) &&
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] p-2 text-sm text-[var(--text-secondary)]">
      {pages > 0 && <>
        <Button variant="ghost" size="none" className="size-8" aria-label="Página anterior" disabled={page === 0} onClick={() => setPage((value) => value - 1)}><ChevronLeft size={16} /></Button>
        <span aria-live="polite">{page + 1} / {pages}</span>
        <Button variant="ghost" size="none" className="size-8" aria-label="Página siguiente" disabled={page + 1 >= pages} onClick={() => setPage((value) => value + 1)}><ChevronRight size={16} /></Button>
      </>}
      {action}
      {raster && <div className="ml-auto flex items-center gap-1">
        <Button variant="ghost" size="none" className="size-8" aria-label="Alejar" disabled={zoom <= 50} onClick={() => setZoom((value) => value - 25)}><ZoomOut size={14} /></Button>
        <Button variant="ghost" size="sm" onClick={() => setZoom(100)} aria-label="Ajustar al ancho">{zoom}%</Button>
        <Button variant="ghost" size="none" className="size-8" aria-label="Acercar" disabled={zoom >= 200} onClick={() => setZoom((value) => value + 25)}><ZoomIn size={14} /></Button>
      </div>}
      {data.kind === 'document' && <span>Vista de contenido de Word · La distribución puede variar.</span>}
      {'truncated' in data && data.truncated && <span role="status">Se muestra una parte del contenido por su tamaño.</span>}
    </footer>) || null;
}

async function loadPreview(
  sessionId: string,
  target: AgentFilePreviewTarget | ArtifactPreviewTarget,
  page: number,
  sheet: number,
  selectedFile: SelectedFile | null,
): Promise<FilePreviewData> {
  if (target.kind === 'resource') {
    const key = JSON.stringify([sessionId, target.resource]);
    if (selectedFile) {
      const data = await agentApi.agentFilePreview(sessionId, selectedFile, page, sheet);
      if (target.resource.split(/[\\/]/).pop() === selectedFile.name) {
        previewSelections.set(key, selectedFile);
        if (previewSelections.size > 100) previewSelections.delete(previewSelections.keys().next().value!);
      }
      return data;
    }
    const remembered = previewSelections.get(key);
    if (remembered) {
      try {
        return await agentApi.agentFilePreview(sessionId, remembered, page, sheet);
      } catch (err) {
        if (errorMessage(err, '') !== 'Un adjunto ya no está disponible; vuelve a adjuntarlo') throw err;
        if (previewSelections.get(key) === remembered) previewSelections.delete(key);
      }
    }
  }
  if (target.kind !== 'artifact') return agentApi.agentFilePreview(sessionId, selectedFile ?? target, page, sheet);
  return agentApi.agentArtifactAction({ session_id: sessionId, artifact_id: target.artifactId, file_index: target.fileIndex,
    action: 'preview', sha256: target.sha256, page, request_id: crypto.randomUUID() }).then((result) => {
    if (!result.png_base64) throw new Error('No se pudo previsualizar el PDF');
    return { kind: 'pdf', name: target.name, size: target.size, png_base64: result.png_base64, pages: result.pages ?? 1, page };
  });
}

function ArtifactReviewButton({ sessionId, target }: { sessionId: string; target: ArtifactPreviewTarget }) {
  const { addToast } = useToast();
  const [reviewed, setReviewed] = useState(target.reviewed);
  const [busy, setBusy] = useState(false);
  const review = async () => {
    setBusy(true);
    try {
      const result = await agentApi.agentArtifactAction({ session_id: sessionId, artifact_id: target.artifactId,
        file_index: target.fileIndex, action: 'review', sha256: target.sha256, request_id: crypto.randomUUID() });
      if (result.reviewed) { setReviewed(true); target.onReviewed(); }
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo marcar el PDF como revisado'), type: 'error' });
    } finally { setBusy(false); }
  };
  return <Button size="sm" disabled={busy || reviewed} onClick={() => void review()}>
    {reviewed ? 'PDF revisado' : 'He revisado este PDF'}
  </Button>;
}

function previewName(source: AgentFilePreviewTarget | ArtifactPreviewTarget) {
  return source.kind === 'resource' ? source.resource.split(/[\\/]/).pop() || source.resource : source.name;
}

export default function AgentFilePreview({ sessionId, target, initialPage = 0, onClose }: {
  sessionId: string; target: AgentFilePreviewTarget | ArtifactPreviewTarget; initialPage?: number; onClose: () => void;
}) {
  const [page, setPage] = useState(initialPage);
  const [sheet, setSheet] = useState(0);
  const [reload, setReload] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [state, setState] = useState<PreviewState>({ kind: 'loading' });
  const [selectedFile, setSelectedFile] = useState<SelectedFile | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState('');
  const [width, setWidth] = useState<number | null>(storedWidth);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const source = selectedFile ?? target;
  const name = previewName(source);
  const selectFile = async () => {
    setSelecting(true);
    setSelectionError('');
    try {
      const { attachments } = await agentApi.agentAttach('files');
      if (attachments.length === 0) return;
      if (attachments.length !== 1) {
        setSelectionError('Selecciona un solo archivo para ver su contenido.');
        return;
      }
      const { id, name: fileName } = attachments[0];
      setPage(0);
      setSheet(0);
      setZoom(100);
      setSelectedFile({ kind: 'attachment', id, name: fileName });
      closeRef.current?.focus();
    } catch (err) {
      setSelectionError(errorMessage(err, 'No se pudo seleccionar el archivo'));
    } finally {
      setSelecting(false);
    }
  };
  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    let active = true;
    setState({ kind: 'loading' });
    void loadPreview(sessionId, target, page, sheet, selectedFile).then((data) => {
      if (active) setState({ kind: 'ready', data });
    }).catch((err: unknown) => {
      if (active) setState({ kind: 'error', message: errorMessage(err, 'No se pudo previsualizar el archivo') });
    });
    return () => { active = false; };
  }, [sessionId, target, selectedFile, page, sheet, reload]);
  const data = state.kind === 'ready' ? state.data : null;
  return <div ref={panelRef} style={{ '--preview-width': `${width ?? 0}px` } as CSSProperties}
    className={`absolute inset-0 z-30 flex md:relative md:inset-auto md:min-w-[320px] md:shrink-0 ${width === null ? 'md:w-1/2 md:max-w-[760px]' : 'md:w-[var(--preview-width)] md:max-w-[calc(100%-360px)]'}`}>
    <PreviewResizer panelRef={panelRef} width={width} setWidth={setWidth} />
  <aside data-quote-preview aria-label="Vista previa de archivo" onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}
    className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-base)]">
    <header className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] p-2">
      <FileText size={16} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
      <div className="min-w-0 flex-1"><h2 className="truncate text-base font-medium text-[var(--text-primary)]" title={name}>{data?.name || name}</h2>
        <p className="text-xs text-[var(--text-muted)]">Vista previa{data ? ` · ${Math.ceil(data.size / 1024)} KB` : ''}</p></div>
      <Button variant="ghost" size="none" className="size-8" aria-label="Recargar vista previa" onClick={() => setReload((value) => value + 1)}><RotateCw size={14} /></Button>
      <Button ref={closeRef} variant="ghost" size="none" className="size-8" aria-label="Cerrar vista previa" onClick={onClose}><X size={16} /></Button>
    </header>
    {state.kind === 'ready' && state.data.kind === 'spreadsheet' && source.kind !== 'artifact'
      ? state.data.rows.length
        ? <SpreadsheetGrid key={`${state.data.sheet}:${reload}`} first={state.data}
          loadPage={async (next) => {
            const more = await loadPreview(sessionId, target, next, sheet, selectedFile);
            if (more.kind !== 'spreadsheet') throw new Error('La hoja cambió de formato');
            return more;
          }} />
        : <p className="min-h-0 flex-1 p-6 text-base text-[var(--text-muted)]">Esta hoja está vacía.</p>
      : <div className="custom-scrollbar min-h-0 flex-1 overflow-auto" aria-busy={state.kind === 'loading'}>
        {state.kind === 'loading' ? <p role="status" className="p-6 text-base text-[var(--text-muted)]">Cargando vista previa…</p>
          : state.kind === 'error' ? (
            <div className="space-y-3 p-6 text-base text-[var(--text-secondary)]">
              <p role="alert">{state.message}</p>
              {source.kind !== 'artifact' && <p>Si tienes el archivo en tu equipo, selecciónalo para verlo aquí.</p>}
              {selectionError && <p role="alert">{selectionError}</p>}
              <div className="flex flex-wrap gap-2">
                {source.kind !== 'artifact' && (
                  <Button size="sm" pending={selecting} onClick={() => void selectFile()}>Seleccionar archivo…</Button>
                )}
                <Button size="sm" variant="secondary" onClick={() => setReload((value) => value + 1)}>
                  Reintentar
                </Button>
              </div>
            </div>
          )
            : <PreviewContent data={state.data} zoom={zoom} />}
      </div>}
    {data?.kind === 'spreadsheet' && data.sheets.length > 1 && <SheetTabs sheets={data.sheets} active={sheet} onSelect={setSheet} />}
    <PreviewFooter data={data} page={page} setPage={setPage} zoom={zoom} setZoom={setZoom}
      action={target.kind === 'artifact' && <ArtifactReviewButton sessionId={sessionId} target={target} />} />
  </aside>
  </div>;
}
