import { useEffect, useState, useSyncExternalStore, useTransition, type RefCallback } from 'react';
import { AppWindow, ExternalLink, Maximize2, Save } from 'lucide-react';
import { agentApi } from '../../api/agentApi';
import { useLiveRef } from '../../hooks/useLiveRef';
import { useToastAction } from '../../hooks/useToastAction';
import MessageMarkdown from './MessageMarkdown';
import { RevisionControls } from './RevisionControls';
import { PanelTool, PanelViewer } from './PanelViewer';
import { parsePageAdjustments, type PageAdjustments, type PagePanelProps } from './panelSchemas';

export type { PageAdjustments };

export const PAGE_HEIGHT = { initial: 360, min: 120, max: 20000 };
const PAGE_REVEAL_MS = 1500;
export const PAGE_INLINE_MAX = 640;
const PAGE_THEME = {
  '--page-text': '--text-primary',
  '--page-muted': '--text-secondary',
  '--page-line': '--border-subtle',
  '--page-field': '--bg-input',
  '--page-accent': '--accent-primary',
} as const;

function loading(frame: HTMLIFrameElement, busy: boolean) {
  frame.classList.toggle('is-loading', busy);
  frame.setAttribute('aria-busy', String(busy));
}

function seatFrame(slot: HTMLElement, frame: HTMLIFrameElement) {
  if (frame.parentElement === slot) return;
  // @external(Chromium) Desde Chromium 133, moveBefore conserva el documento del iframe. appendChild puede descartarlo.
  if (frame.isConnected && slot.isConnected && typeof slot.moveBefore === 'function') slot.moveBefore(frame, null);
  else slot.appendChild(frame);
}

function observeRoot(attribute: string, update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributeFilter: [attribute] });
  return () => observer.disconnect();
}

export function useAgentPageFrame(url: string, title: string, colorScheme: 'light' | 'dark',
  onHeight?: (height: number) => void, onAdjustments?: (values: PageAdjustments) => void,
  onLivingMessage?: (data: unknown) => void) {
  const latest = useLiveRef({ url, title, colorScheme, onHeight, onAdjustments, onLivingMessage });
  const [frame] = useState(function createPageFrame() {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.referrerPolicy = 'no-referrer';
    let revealTimer: number | undefined;
    let loaded = false;
    iframe.onload = () => {
      if (loaded && latest.current.onLivingMessage) return latest.current.onLivingMessage({ type: 'living-error' });
      loaded = true;
      sendTheme();
      if (latest.current.onLivingMessage) return;
      window.clearTimeout(revealTimer);
      revealTimer = window.setTimeout(() => loading(iframe, false), PAGE_REVEAL_MS);
    };
    let inlineHeight: number | undefined;
    const slots: Record<'clip' | 'viewer', HTMLDivElement | null> = { clip: null, viewer: null };
    function sendTheme() {
      const { colorScheme } = latest.current;
      iframe.style.colorScheme = colorScheme;
      if (!iframe.contentWindow) return;
      const tokens = getComputedStyle(document.documentElement);
      const vars = Object.fromEntries(Object.entries(PAGE_THEME).map(([name, token]) => [name, tokens.getPropertyValue(token).trim()]));
      if (latest.current.onLivingMessage) vars['--page-background'] = tokens.getPropertyValue('--bg-surface').trim();
      iframe.contentWindow.postMessage({ type: 'antares-page-theme', colorScheme, vars }, '*');
    }
    function sync() {
      const slot = slots.viewer ?? slots.clip;
      if (!slot) {
        window.clearTimeout(revealTimer);
        iframe.remove();
        iframe.removeAttribute('src');
        return;
      }
      const { url, title } = latest.current;
      if (!url) return;
      iframe.title = title;
      if (iframe.getAttribute('src') !== url) {
        window.clearTimeout(revealTimer);
        inlineHeight = undefined;
        loaded = false;
        received = 0;
        loading(iframe, true);
        iframe.style.height = `${PAGE_HEIGHT.initial}px`;
        iframe.setAttribute('src', url);
      }
      if (slots.clip && iframe.parentElement !== slot) {
        const height = `${inlineHeight ?? PAGE_HEIGHT.initial}px`;
        slots.clip.style.height = slots.viewer ? height : '';
        if (!slots.viewer) iframe.style.height = height;
        else if (latest.current.onLivingMessage) iframe.style.height = '100%';
      }
      seatFrame(slot, iframe);
    }
    let start = 0;
    let received = 0;
    function onMessage({ source, data, origin }: MessageEvent) {
      if (!iframe.contentWindow || source !== iframe.contentWindow) return;
      const living = latest.current.onLivingMessage;
      if (living) {
        if (origin !== 'null') return;
        const now = performance.now();
        if (now - start >= 1000) { start = now; received = 0; }
        if (++received > 120) return;
        if (data?.type !== 'antares-page-height') return living(data);
        if (!Number.isFinite(data.height) || data.height < 0 || Object.keys(data).length !== 2) return;
      }
      if (data?.type === 'antares-design-adjustments' && latest.current.onAdjustments) {
        const values = parsePageAdjustments(data.adjustments);
        if (values) latest.current.onAdjustments(values);
      }
      if (data?.type !== 'antares-page-height') return;
      const next = Math.ceil(Number(data.height));
      if (!Number.isFinite(next)) return;
      const height = Math.min(living ? PAGE_INLINE_MAX : PAGE_HEIGHT.max, Math.max(PAGE_HEIGHT.min, next));
      if (living && slots.viewer) {
        inlineHeight = height;
        return;
      }
      if (!slots.viewer && height === inlineHeight) return;
      iframe.style.height = `${height}px`;
      loading(iframe, false);
      if (slots.viewer) return;
      inlineHeight = height;
      latest.current.onHeight?.(height);
    }
    // @external(React 19) React libera la ref antes de removeChild, cuando el iframe aún está conectado.
    const seat = (key: keyof typeof slots): RefCallback<HTMLDivElement> => node => { slots[key] = node; sync(); };
    return { sync, sendTheme, onMessage, clipSeat: seat('clip'), viewerSeat: seat('viewer') };
  });
  useEffect(frame.sync, [frame, url, title]);
  useEffect(frame.sendTheme, [frame, colorScheme, url]);
  useEffect(() => {
    window.addEventListener('message', frame.onMessage);
    const stop = observeRoot('style', frame.sendTheme);
    return () => { window.removeEventListener('message', frame.onMessage); stop(); };
  }, [frame]);
  return { clipSeat: frame.clipSeat, viewerSeat: frame.viewerSeat };
}

const observeTheme = (update: () => void) => observeRoot('data-theme', update);

export function usePageActions(session_id: string, artifact_id: string, sha256?: string) {
  const toast = useToastAction();
  const color_scheme = useSyncExternalStore(observeTheme, () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const request = { session_id, artifact_id, sha256, file_index: 0, color_scheme } as const;
  const open = () => toast(() => agentApi.agentArtifactAction({ ...request, action: 'open' }),
    { error: 'No se pudo abrir la página', rethrow: false });
  return { request, open };
}

type Page = { kind: 'loading' | 'failed' } | { kind: 'ready'; url: string; sha256?: string; design_current?: boolean; markdown?: string; summary?: string; size?: number };

export function PagePanel({ props, sessionId }: { props: PagePanelProps; sessionId: string }) {
  const toast = useToastAction();
  const [page, setPage] = useState<Page>({ kind: 'loading' });
  const [revision, setRevision] = useState<{ original: string; sha256?: string }>();
  const [adjustments, setAdjustments] = useState<PageAdjustments>({});
  const [saving, startSaving] = useTransition();
  const [clipped, setClipped] = useState(false);
  const [full, setFull] = useState(false);
  const sha256 = revision?.original === props.sha256 ? revision.sha256 : props.sha256;
  const { request, open } = usePageActions(sessionId, props.artifact_id, sha256);
  useEffect(() => {
    let active = true;
    setPage({ kind: 'loading' });
    setAdjustments({});
    function show(result?: Awaited<ReturnType<typeof agentApi.agentArtifactAction>>) {
      if (active) setPage(result?.url ? { ...result, kind: 'ready', url: result.url } : { kind: 'failed' });
    }
    void agentApi.agentArtifactAction({ ...request, action: 'embed' }).then(show, () => show());
    return () => { active = false; };
  }, [sessionId, props.artifact_id, sha256]);

  const current = page.kind === 'ready' ? page : undefined;
  const editable = current?.design_current;
  const { clipSeat, viewerSeat } = useAgentPageFrame(current?.url ?? '', props.title, request.color_scheme,
    height => setClipped(height > PAGE_INLINE_MAX), editable ? setAdjustments : undefined);
  const select = (sha256?: string) => setRevision({ original: props.sha256, sha256 });
  async function save() {
    const hash = current?.sha256;
    if (!editable || !hash) return;
    await toast(async () => {
      const result = await agentApi.agentArtifactAction({ ...request, sha256: hash, action: 'save_design_adjustments', adjustments });
      if (!result.sha256) throw new Error('El guardado no devolvió la revisión del diseño');
      select(result.sha256);
    }, { success: 'Ajustes de diseño guardados', error: 'No se pudieron guardar los ajustes de diseño', rethrow: false });
  }
  const saveButton = editable && Object.keys(adjustments).length > 0 &&
    <PanelTool icon={Save} label="Guardar ajustes" title="Guardar ajustes" disabled={saving} onClick={() => startSaving(save)} />;
  const inlineSave = !full && saveButton;
  const showCurrentVersion = current?.design_current === false;
  const expand = () => setFull(true);
  const info = current && <div className="text-sm text-[var(--text-secondary)]">
    <p className="truncate">{props.title} · {current.markdown ? 'Markdown' : 'Página'}
      {current.size !== undefined && ' · ' + Math.ceil(current.size / 1024) + ' KiB'} · v{sha256?.slice(0, 7)}</p>
    {current.summary && <p className="truncate">{current.summary}</p>}
  </div>;
  if (current?.markdown !== undefined) return <section aria-label={`Página ${props.title}`} className="agent-panel space-y-2">
    {info}
    <div className="max-h-96 overflow-y-auto"><MessageMarkdown text={current.markdown} /></div>
    <RevisionControls key={sha256} request={request} onSaved={select} />
  </section>;
  return <section aria-label={`Página ${props.title}`} className="agent-panel agent-panel__page">
    {info}
    <RevisionControls key={sha256} request={request} onSaved={select} />
    {page.kind === 'failed' && <p role="status" className="agent-panel__note">Esta versión de la página ya no está disponible.</p>}
    {page.kind === 'loading' && <div className="agent-panel__skeleton" style={{ height: PAGE_HEIGHT.initial }} aria-busy="true" />}
    {current && <>
      {(!clipped || inlineSave || showCurrentVersion) && <div className="agent-panel__toolbar">
        {inlineSave}
        {showCurrentVersion && <button type="button" className="agent-panel__more" onClick={() => select()}>Abrir versión actual</button>}
        {!clipped && <PanelTool icon={Maximize2} label={`Abrir página ${props.title} en vista completa`} title="Pantalla completa" onClick={expand} />}
      </div>}
      <div className={`agent-panel__clip${clipped ? ' is-clipped' : ''}`} style={{ maxHeight: PAGE_INLINE_MAX }}>
        <div ref={clipSeat} />
        {clipped && <button type="button" className="agent-panel__more is-floating" onClick={expand}>
          Ver todo<Maximize2 size={12} aria-hidden="true" />
        </button>}
      </div>
      {full && <PanelViewer title={props.title} icon={AppWindow} onClose={() => setFull(false)}
        actions={<>{saveButton}<PanelTool icon={ExternalLink} label="Abrir en una ventana aparte" title="Abrir en una ventana aparte" onClick={open} /></>}>
        <div ref={viewerSeat} className="agent-panel-viewer__content agent-panel-viewer__content--page" />
      </PanelViewer>}
    </>}
  </section>;
}
