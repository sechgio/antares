import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  FileUp,
  Globe,
  Hand,
  Loader2,
  Maximize2,
  Minimize2,
  MoreVertical,
  PenLine,
  Plus,
  RotateCw,
  X,
} from 'lucide-react';
import { agentApi, type AgentBrowserEngine, type AgentBrowserState, type AgentBrowserTab } from '../../api/agentApi';
import { onNotify } from '../../api/core';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import { useDialog } from '../../hooks/useDialog';
import BrowserAnnotator from './BrowserAnnotator';
import useAgentBrowserViewport from './useAgentBrowserViewport';
import { ANNOTATABLE_FILES, fileSource, type AnnotationSource } from './annotationSource';

const EMPTY: AgentBrowserState = {
  open: false,
  url: '',
  title: '',
  loading: false,
  can_go_back: false,
  can_go_forward: false,
  docked: false,
  user_control: false,
  busy_until: 0,
  busy_reason: '',
  active_tab: 'agent',
  tabs: [],
};

const MAX_USER_TABS = 8;
const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-base text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-input)] disabled:pointer-events-none disabled:opacity-40';

function useMenuVisibility(
  popupRef: RefObject<HTMLElement | null>,
  pageRef: RefObject<HTMLElement | null>,
  position: unknown,
  pageOnTop: boolean,
): 'visible' | 'hidden' {
  const [overPage, setOverPage] = useState(false);
  useLayoutEffect(() => {
    const popup = popupRef.current;
    const page = pageRef.current;
    if (!position || !popup || !page) return;
    const a = popup.getBoundingClientRect();
    const b = page.getBoundingClientRect();
    setOverPage(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top);
  });
  return position && !(pageOnTop && overPage) ? 'visible' : 'hidden';
}

function tabRole(tab: AgentBrowserTab): NonNullable<AgentBrowserTab['role']> {
  if (tab.role) return tab.role;
  if (tab.label.startsWith('Agente · ')) return 'conversation';
  return tab.id === 'agent' ? 'agent' : 'user';
}

const isAgentTab = (tab: AgentBrowserTab) => tabRole(tab) !== 'user';

function BrowserControlStatus({
  open,
  userControl,
  waitingForControl,
  handoverCallId,
  busySeconds,
  onControl,
  onAllow,
}: {
  open: boolean;
  userControl: boolean;
  waitingForControl: boolean;
  handoverCallId?: string;
  busySeconds: number;
  onControl: (user: boolean) => Promise<boolean>;
  onAllow: () => void;
}) {
  const [continued, setContinued] = useState<string>();
  const [tookControl, setTookControl] = useState(false);
  const handover = waitingForControl || (userControl && tookControl) || (!!handoverCallId && handoverCallId !== continued);
  if (!userControl && !(open && handover) && !busySeconds) return null;
  const take = open && handover && !userControl;
  const message = userControl
    ? handover ? 'Tienes el control. Completa el paso y pulsa Continuar.'
      : 'Tienes el control: el agente no usará el navegador hasta que se lo devuelvas.'
    : take ? 'El agente espera a que completes el paso en esta página.'
      : `El agente espera porque usaste la página. Se reanudará en ${busySeconds} s.`;
  const label = userControl ? handover ? 'Continuar' : 'Devolver' : take ? 'Tomar el control' : 'Permitir al agente';
  return (
    <div
      role="status"
      className={`flex shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] px-3 py-1.5 text-sm ${userControl ? 'text-[var(--accent-yellow)]' : 'text-[var(--text-secondary)]'}`}
    >
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        onClick={async () => {
          if (!userControl && !take) return onAllow();
          if (await onControl(take)) {
            setTookControl(take);
            if (userControl) setContinued(handoverCallId);
          }
        }}
        className={`shrink-0 rounded-sm px-1.5 py-0.5 text-xs font-medium hover:bg-[var(--bg-input)] ${userControl ? '' : 'text-[var(--accent-primary-hover)]'}`}
      >
        {label}
      </button>
    </div>
  );
}

function useBrowserState(reportFailure: (active: boolean, message: string) => void) {
  const [snapshot, setState] = useState<AgentBrowserState | null>(null);
  const [draftAddress, setDraftAddress] = useState<string | null>(null);
  const state = snapshot ?? EMPTY;
  useEffect(() => {
    let alive = true;
    void agentApi
      .agentBrowser('state')
      .then((next) => {
        if (alive) setState(current => current ?? next);
      })
      .catch(() => reportFailure(alive, 'No se pudo consultar el estado del navegador.'));
    const stop = onNotify((method, params) => {
      if (method === 'agent.browser' && params && typeof params === 'object') setState(params as AgentBrowserState);
    });
    return () => {
      alive = false;
      stop();
    };
  }, [reportFailure]);
  return { state, ready: snapshot !== null, setState, address: draftAddress ?? state.url, draftAddress, setDraftAddress };
}

export default function AgentBrowserPanel({
  onClose,
  onAnnotate,
  handoverCallId,
}: {
  onClose: () => void;
  onAnnotate?: (files: File[], source: string, notes: string[]) => void;
  handoverCallId?: string;
}) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const reportFailure = useCallback((active: boolean, message: string) => {
    if (active) addToast({ type: 'error', message });
  }, [addToast]);
  const { state, ready, setState, address, draftAddress, setDraftAddress } = useBrowserState(reportFailure);
  const [width, setWidth] = useState<number | null>(null);
  const [layout, setLayout] = useState({ width: 340, available: 0 });
  const [drag, setDrag] = useState<{ pointerId: number; x: number; width: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const panelRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [shot, setShot] = useState<{ source: AnnotationSource; web: boolean } | null>(null);
  const [engines, setEngines] = useState<AgentBrowserEngine[]>([]);
  const activeTab = state.active_tab ?? 'agent';
  const externalAgent = activeTab === 'agent' && !!state.engine;
  const menu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    align: 'end',
    estimatedWidth: 240,
    estimatedHeight: 100,
    stopEscapePropagation: true,
  });
  const { frozenPage, pagePaused, pageOnTop, annotatingRef, capturingRef, reportRef, dockViewport, releaseFrozen } =
    useAgentBrowserViewport({ viewportRef, panelRef, open: state.open && !externalAgent, setLayout });
  const minWidth = layout.available ? Math.min(340, layout.available / 2) : 340;
  const maxWidth = layout.available ? Math.max(minWidth, layout.available - 320) : 760;
  const clampWidth = (value: number) => Math.min(maxWidth, Math.max(minWidth, value));
  const expanded = width !== null && clampWidth(width) >= maxWidth;
  const tabs = state.tabs ?? [];
  const selectedTab = { tab: activeTab };
  const displayedTab = tabs.find((tab) => tab.id === activeTab);
  const userTab = activeTab !== 'agent' && !(displayedTab && isAgentTab(displayedTab));
  const atTabCap = tabs.filter((tab) => !isAgentTab(tab)).length >= MAX_USER_TABS;
  const busySeconds =
    !userTab && state.busy_until && !state.user_control ? Math.max(0, Math.ceil((state.busy_until - now) / 1000)) : 0;

  useEffect(() => {
    if (userTab || !state.busy_until || state.user_control) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [state.busy_until, state.user_control, userTab]);

  const menuVisibility = useMenuVisibility(menu.popupRef, viewportRef, menu.position, pageOnTop);

  useEffect(() => {
    if (!menu.isOpen) return undefined;
    let alive = true;
    void agentApi
      .agentBrowserEngines()
      .then((next) => {
        if (alive) setEngines(next.available);
      })
      .catch(() => reportFailure(alive, 'No se pudieron consultar los navegadores disponibles.'));
    return () => {
      alive = false;
    };
  }, [menu.isOpen, reportFailure]);

  const chooseEngine = async (engine: string) => {
    menu.close();
    if (
      engine === 'chrome-session' &&
      !(await confirm({
        title: '¿Usar tu sesión de Chrome?',
        description:
          'El agente abrirá su propia pestaña en tu Chrome, con tus sesiones iniciadas. No verá tus otras pestañas y ' +
          'te pedirá permiso antes de abrir cada sitio nuevo. Chrome también te pedirá confirmación.',
        confirmLabel: 'Conectar',
      }))
    )
      return;
    try {
      setState(await agentApi.agentBrowserSetEngine(engine));
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo cambiar el navegador del agente'), type: 'error' });
    }
  };

  const run = async (
    action: Exclude<Parameters<typeof agentApi.agentBrowser>[0], 'state' | 'bounds'>,
    extra: Pick<NonNullable<Parameters<typeof agentApi.agentBrowser>[1]>, 'url' | 'user' | 'tab'> = {},
  ) => {
    try {
      setState(await agentApi.agentBrowser(action, extra));
      return true;
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo usar el navegador'), type: 'error' });
      return false;
    }
  };

  const newTab = async () => {
    if (await run('new')) addressRef.current?.focus();
  };

  const controlSelectedTab = (user: boolean) => run('control', { user, ...selectedTab });

  const annotate = async (open: boolean) => {
    if (!open) {
      annotatingRef.current = false;
      setShot(null);
      releaseFrozen();
      reportRef.current();
      return;
    }
    capturingRef.current = true;
    try {
      if (!(await dockViewport())) throw new Error('El navegador no está visible');
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      await dockViewport();
      const capture = await agentApi.agentBrowserCapture();
      capturingRef.current = false;
      releaseFrozen();
      annotatingRef.current = true;
      setShot({ source: { name: capture.url, count: 1, page: async () => capture }, web: true });
      reportRef.current();
    } catch (err) {
      capturingRef.current = false;
      reportRef.current();
      addToast({ message: errorMessage(err, 'No se pudo capturar la página'), type: 'error' });
    }
  };

  const annotateFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const source = await fileSource(file);
      releaseFrozen();
      annotatingRef.current = true;
      setShot({ source, web: false });
      reportRef.current();
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo abrir el archivo'), type: 'error' });
    }
  };

  const iconButton =
    'flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40';
  const navButton =
    'flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40';

  return (
    <div
      ref={panelRef}
      className="relative flex w-[clamp(340px,44%,760px)] shrink-0 max-md:absolute max-md:inset-0 max-md:z-30 max-md:!w-full max-md:!max-w-full"
      style={{
        width: width === null ? undefined : clampWidth(width),
        maxWidth: layout.available ? maxWidth : undefined,
      }}
    >
      <div
        role="separator"
        tabIndex={0}
        aria-label="Ancho del navegador del agente"
        aria-orientation="vertical"
        aria-valuemin={Math.round(minWidth)}
        aria-valuemax={Math.round(maxWidth)}
        aria-valuenow={Math.round(width === null ? layout.width : clampWidth(width))}
        title="Arrastra para cambiar el ancho · Doble clic para restablecer"
        className="agent-browser-resizer max-md:hidden"
        data-resizing={drag ? 'true' : undefined}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({
            pointerId: event.pointerId,
            x: event.clientX,
            width: panelRef.current?.getBoundingClientRect().width ?? layout.width,
          });
        }}
        onPointerMove={(event) => {
          if (drag?.pointerId === event.pointerId) setWidth(clampWidth(drag.width + drag.x - event.clientX));
        }}
        onPointerUp={() => setDrag(null)}
        onPointerCancel={() => setDrag(null)}
        onLostPointerCapture={() => setDrag(null)}
        onDoubleClick={() => setWidth(null)}
        onKeyDown={(event) => {
          const current = width === null ? layout.width : clampWidth(width);
          const next = { ArrowLeft: current + 24, ArrowRight: current - 24, Home: minWidth, End: maxWidth }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          setWidth(clampWidth(next));
        }}
      />
      <aside
        aria-label="Navegador del agente"
        className="agent-browser flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]"
      >
        <div className="flex h-[34px] shrink-0 items-center gap-1 pl-2 pr-2">
          <div
            role="tablist"
            aria-label="Pestañas del navegador"
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          >
            {tabs.map((tab) => {
              const agent = isAgentTab(tab);
              const conversation = tabRole(tab) === 'conversation';
              const canClose = tab.id !== 'agent' || conversation;
              const name = conversation ? tab.label : tab.title || tab.label;
              return (
                <div
                  key={tab.id}
                  className={`group flex h-6 min-w-[72px] max-w-[180px] shrink items-center rounded-sm transition-colors ${
                    tab.active
                      ? 'bg-[var(--bg-input)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[color-mix(in_srgb,var(--bg-input)_60%,transparent)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab.active}
                    aria-label={agent && tab.title ? `${tab.label}: ${tab.title}` : name}
                    title={tab.url || name}
                    onClick={() => void run('tab', { tab: tab.id })}
                    onAuxClick={(event) => {
                      if (event.button === 1 && canClose) void run('close', { tab: tab.id });
                    }}
                    className={`flex h-6 min-w-0 flex-1 items-center gap-1.5 pl-2 pr-1 text-left text-sm ${tab.active ? 'font-semibold' : 'font-medium'}`}
                  >
                    {tab.loading ? (
                      <Loader2 size={12} className="shrink-0 animate-spin text-[var(--text-muted)]" />
                    ) : agent ? (
                      <Bot size={12} className="shrink-0 text-[var(--text-muted)]" />
                    ) : (
                      <Globe size={12} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                    )}
                    <span className="min-w-0 truncate">{name}</span>
                    {tab.user_control && (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-[var(--accent-yellow)]"
                        title="Tienes el control"
                      />
                    )}
                  </button>
                  {!canClose ? (
                    <span className="w-1.5 shrink-0" />
                  ) : (
                    <button
                      type="button"
                      aria-label={`Cerrar ${name}`}
                      title="Cerrar pestaña"
                      onClick={() => void run('close', { tab: tab.id })}
                      className={`flex size-6 shrink-0 items-center justify-center rounded-sm text-[var(--text-muted)] transition-opacity hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100 ${tab.active ? 'opacity-100' : 'opacity-0'}`}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <button
            type="button"
            className={iconButton}
            aria-label="Nueva pestaña"
            title={atTabCap ? `Puedes tener hasta ${MAX_USER_TABS} pestañas abiertas` : 'Nueva pestaña'}
            disabled={atTabCap}
            onClick={() => void newTab()}
          >
            <Plus size={16} />
          </button>
          <button
            ref={menu.triggerRef}
            type="button"
            className={iconButton}
            aria-label="Más opciones del navegador"
            aria-haspopup="menu"
            aria-expanded={menu.isOpen}
            onClick={menu.toggle}
          >
            <MoreVertical size={14} />
          </button>
          <button
            type="button"
            className={`${iconButton} max-md:hidden`}
            aria-label={expanded ? 'Restaurar el ancho del navegador' : 'Expandir el navegador'}
            title={expanded ? 'Restaurar' : 'Expandir'}
            onClick={() => setWidth(expanded ? null : maxWidth)}
          >
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button type="button" className={`${iconButton} max-md:size-10`} aria-label="Cerrar el navegador" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        {menu.isOpen &&
          createPortal(
            <div
              ref={menu.popupRef}
              role="menu"
              aria-label="Opciones del navegador"
              className="fixed z-menu-raised w-[240px] rounded-xl border border-[var(--border-medium)] bg-[var(--bg-surface)] p-1.5 shadow-lg"
              style={{
                top: menu.position?.top ?? -9999,
                left: menu.position?.left ?? -9999,
                visibility: menuVisibility,
              }}
            >
              {!userTab && (
                <button
                  type="button"
                  role="menuitem"
                  className={MENU_ITEM}
                  disabled={!state.open && !state.user_control}
                  onClick={() => {
                    menu.close();
                    void run('control', { user: !state.user_control, ...selectedTab });
                  }}
                >
                  <Hand size={14} className="text-[var(--text-secondary)]" />
                  {state.user_control ? 'Devolver el control al agente' : 'Tomar el control'}
                </button>
              )}
              {onAnnotate && (
                <button
                  type="button"
                  role="menuitem"
                  className={MENU_ITEM}
                  disabled={!state.open && !shot}
                  onClick={() => {
                    menu.close();
                    void annotate(!shot);
                  }}
                >
                  <PenLine size={14} className="text-[var(--text-secondary)]" />
                  {shot ? 'Dejar de anotar' : 'Anotar la página'}
                </button>
              )}
              {onAnnotate && !shot && (
                <button
                  type="button"
                  role="menuitem"
                  className={MENU_ITEM}
                  onClick={() => {
                    menu.close();
                    fileRef.current?.click();
                  }}
                >
                  <FileUp size={14} className="text-[var(--text-secondary)]" /> Anotar un archivo…
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className={MENU_ITEM}
                disabled={atTabCap}
                onClick={() => {
                  menu.close();
                  void newTab();
                }}
              >
                <Plus size={14} className="text-[var(--text-secondary)]" /> Nueva pestaña
              </button>
              {engines.length > 0 && (
                <div
                  role="group"
                  aria-label="Navegador del agente"
                  className="mt-1 border-t border-[var(--border-subtle)] pt-1"
                >
                  <p className="px-2.5 pb-0.5 pt-1 text-xs text-[var(--text-muted)]">Navegador del agente</p>
                  {[{ id: 'integrado', label: 'Integrado' }, ...engines].map((engine) => {
                    const checked = (state.engine?.id ?? 'integrado') === engine.id;
                    return (
                      <button
                        key={engine.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={checked}
                        className={MENU_ITEM}
                        onClick={() => {
                          if (checked) menu.close();
                          else void chooseEngine(engine.id);
                        }}
                      >
                        <Check size={14} className={checked ? 'text-[var(--text-secondary)]' : 'invisible'} />
                        {engine.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>,
            document.body,
          )}
        <div className="relative flex h-7 shrink-0 items-center gap-0.5 border-t border-[var(--border-subtle)] px-2">
          {state.open && state.loading && (
            <div role="progressbar" aria-label="Cargando la página" className="agent-browser-progress" />
          )}
          <button
            type="button"
            className={navButton}
            aria-label="Atrás"
            disabled={!state.can_go_back}
            onClick={() => void run('back', selectedTab)}
          >
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            className={navButton}
            aria-label="Adelante"
            disabled={!state.can_go_forward}
            onClick={() => void run('forward', selectedTab)}
          >
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            className={navButton}
            aria-label="Recargar"
            aria-busy={state.loading}
            disabled={!state.open}
            onClick={() => void run('reload', selectedTab)}
          >
            <span className="relative inline-flex shrink-0" aria-hidden="true">
              <RotateCw size={14} className={state.loading ? 'invisible' : undefined} />
              {state.loading && <Loader2 size={14} className="absolute inset-0 animate-spin" />}
            </span>
          </button>
          <form
            className="mx-1 min-w-0 flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (!address.trim()) return;
              setDraftAddress(null);
              addressRef.current?.blur();
              void run('open', { url: address, ...selectedTab });
            }}
          >
            <input
              ref={addressRef}
              value={address}
              onChange={(event) => setDraftAddress(event.target.value)}
              onFocus={(event) => {
                setDraftAddress(state.url);
                event.target.select();
              }}
              onBlur={() => setDraftAddress(null)}
              placeholder="Busca o escribe una URL"
              aria-label="Dirección del navegador del agente"
              spellCheck={false}
              className={`agent-browser-address h-6 w-full rounded-md bg-transparent px-2 text-sm outline-none transition-colors placeholder:text-[var(--text-muted)] hover:bg-[color-mix(in_srgb,var(--bg-input)_22%,transparent)] focus:bg-[color-mix(in_srgb,var(--bg-input)_35%,transparent)] focus:shadow-[inset_0_-1px_0_0_var(--border-medium)] ${
                draftAddress ? 'text-left text-[var(--text-primary)]' : 'text-center text-[var(--text-secondary)]'
              }`}
            />
          </form>
        </div>
        {!userTab && (
          <BrowserControlStatus
            key={activeTab}
            open={state.open}
            userControl={state.user_control}
            waitingForControl={state.busy_reason === 'control' && !state.user_control}
            handoverCallId={state.busy_reason === undefined && activeTab === 'agent' ? handoverCallId : undefined}
            busySeconds={busySeconds}
            onControl={controlSelectedTab}
            onAllow={() => void run('allow', selectedTab)}
          />
        )}
        <div
          ref={viewportRef}
          data-testid="agent-browser-viewport"
          className="relative min-h-0 flex-1 overflow-hidden border-t border-[var(--border-subtle)] bg-[var(--bg-base)]"
        >
          {frozenPage && state.open && (
            <img
              src={frozenPage}
              alt=""
              aria-hidden="true"
              draggable={false}
              data-testid="agent-browser-frozen"
              className="pointer-events-none absolute inset-0 z-[1] size-full object-fill"
            />
          )}
          {pagePaused && !frozenPage && state.open && !shot && (
            <div className="pointer-events-none absolute inset-0 z-[1] flex flex-col items-center justify-center gap-1 bg-[var(--bg-surface)] px-6 text-center">
              <Globe size={20} className="text-[var(--text-muted)]" />
              <p className="text-sm text-[var(--text-muted)]">Vista en pausa</p>
            </div>
          )}
          {externalAgent && (
            <div role="status" className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
              <Globe size={24} className="mb-1.5 text-[var(--text-muted)]" />
              <p className="text-base font-medium text-[var(--text-primary)]">
                El agente navega en {state.engine?.label}
              </p>
              <p className="max-w-xs text-sm text-[var(--text-muted)]">
                {state.engine?.id === 'chrome-session'
                  ? 'Usa su propia pestaña en tu Chrome, con tus sesiones; no ve tus otras pestañas.'
                  : 'Abre las páginas en una ventana aparte, con un perfil propio separado de tus perfiles.'}
              </p>
            </div>
          )}
          {ready && !state.open && !externalAgent && (
            <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
              <Globe size={24} className="mb-1.5 text-[var(--text-muted)]" />
              <p className="text-base font-medium text-[var(--text-primary)]">
                {userTab ? 'Explorar la web' : 'Pestaña del agente'}
              </p>
              <p className="max-w-xs text-sm text-[var(--text-muted)]">
                {userTab
                  ? 'Busca algo o escribe una URL para abrir un sitio.'
                  : 'Aquí verás las páginas que abra el agente.'}
              </p>
            </div>
          )}
          {shot && onAnnotate && (
            <BrowserAnnotator
              source={shot.source}
              onPick={shot.web ? (x, y) => agentApi.agentBrowserInspect(x, y) : undefined}
              onClose={() => void annotate(false)}
              onSubmit={({ files, notes }) => {
                onAnnotate(files, shot.source.name, notes);
                void annotate(false);
              }}
            />
          )}
          <input
            ref={fileRef}
            type="file"
            accept={ANNOTATABLE_FILES}
            aria-label="Archivo para anotar"
            className="hidden"
            onChange={(event) => {
              void annotateFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </div>
      </aside>
    </div>
  );
}
