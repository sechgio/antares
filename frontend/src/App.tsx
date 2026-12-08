import React, { useState, Suspense, useCallback, useEffect, useRef, startTransition } from 'react';
import Sidebar from './components/layout/Sidebar';
import TitleBar from './components/layout/TitleBar';
import { ToastProvider, useToast } from './hooks/useToast';
import { DialogProvider } from './hooks/useDialog';
import { useKeyboardShortcut } from './hooks/useKeyboardShortcut';
import ToastContainer from './components/ui/Toast';
import Dialog from './components/ui/Dialog';
import ErrorBoundary from './components/ui/ErrorBoundary';
import { DEFAULT_TAB, FULL_BLEED_TABS, TAB_DEFINITIONS, type TabId, type ConfigSectionId } from './navigation';
import { AuthProvider, useAuth } from './auth/AuthContext';
import EspaciosAuthSkeleton from './components/espacios/components/EspaciosAuthSkeleton';
import { subscribeHistoryReexecute } from './components/history/historyEvents';
import { agentApi } from './api/agentApi';
import { useTranscriptCacheOwner } from './components/agent/transcriptCache';
import { api, onNotify } from './api';
import { acknowledgeCanvasFlush, hasCanvasFlushOwner } from './utils/ackCanvasFlush';
import { reportFrontendError } from './utils/observability';
import { errorMessage } from '@/utils/errors';
import { bootThemeFromBackend } from './utils/themeApplier';
import { usePluginEnabled } from './plugins';
import { KEEP_ALIVE_VIEWS, useKeepAliveViews } from './hooks/useKeepAliveViews';
import { runStaggeredIdle } from './utils/staggeredIdle';
import PreviewPanelView from './components/preview-panel/PreviewPanelView';

const LoginScreen = React.lazy(() => import('./auth/LoginScreen'));
const SettingsModal = React.lazy(() => import('./components/settings/SettingsModal'));
const PetMascot = React.lazy(() => import('./components/layout/PetMascot'));
const StickyNotesLayer = React.lazy(() => import('./components/sticky-notes/StickyNotesLayer'));

const loadConversionView = () => import('./components/conversion/ConversionView');
const loadFormatosView = () => import('./components/formatos/FormatosView');
const loadSelladorView = () => import('./components/sellador');
const loadPadronView = () => import('./components/padron/PadronView');
const loadVolantesView = () => import('./components/volantes/VolantesView');
const loadReportesCampoView = () => import('./components/reportes-campo');
const loadImageOptimizerView = () => import('./components/image-optimizer');
const loadPreviewPanelView = () => import('./components/preview-panel/PreviewPanelView');
const loadTechnicalReportsView = () => import('./components/technical-reports');
const loadInformesV2View = () => import('./components/informes-v2');
const loadPanelAvisoCorteView = () => import('./components/panel-aviso-corte');
const loadUbicacionesView = () => import('./components/UbicacionesView');
const loadEvidenciaVolanteoView = () => import('./components/evidencia-volanteo');
const loadAutoIMGView = () => import('./components/autoimg');
const loadFichasTecnicasView = () => import('./components/fichas-tecnicas');
const loadEspaciosView = () => import('./components/espacios');
const loadCanvasView = () => import('./components/canvas');
const loadAgentView = () => import('./components/agent');
const loadComplementosView = () => import('./components/complementos/ComplementosView');
const loadDesignView = () => import('./components/design');

const ConversionView = React.lazy(loadConversionView);
const FormatosView = React.lazy(loadFormatosView);
const SelladorView = React.lazy(loadSelladorView);
const PadronView = React.lazy(loadPadronView);
const VolantesView = React.lazy(loadVolantesView);
const ReportesCampoView = React.lazy(loadReportesCampoView);
const ImageOptimizerView = React.lazy(loadImageOptimizerView);
const TechnicalReportsView = React.lazy(loadTechnicalReportsView);
const InformesV2View = React.lazy(loadInformesV2View);
const PanelAvisoCorteView = React.lazy(loadPanelAvisoCorteView);
const UbicacionesView = React.lazy(() =>
  loadUbicacionesView().then((m) => ({ default: m.UbicacionesView })),
);
const EvidenciaVolanteoView = React.lazy(loadEvidenciaVolanteoView);
const AutoIMGView = React.lazy(loadAutoIMGView);
const FichasTecnicasView = React.lazy(loadFichasTecnicasView);
const EspaciosView = React.lazy(loadEspaciosView);
const CanvasView = React.lazy(loadCanvasView);
const AgentView = React.lazy(loadAgentView);
const ComplementosView = React.lazy(loadComplementosView);
const DesignView = React.lazy(loadDesignView);

type ViewLoader = () => Promise<unknown>;
const VIEW_LOADERS: Record<TabId, ViewLoader> = {
  espacios: loadEspaciosView,
  convert: loadConversionView,
  formatos: loadFormatosView,
  sellador: loadSelladorView,
  padron: loadPadronView,
  volantes: loadVolantesView,
  reportesCampo: loadReportesCampoView,
  technicalReports: loadTechnicalReportsView,
  informesV2: loadInformesV2View,
  imageOptimizer: loadImageOptimizerView,
  previewPanel: loadPreviewPanelView,
  canvas: loadCanvasView,
  agent: loadAgentView,
  complementos: loadComplementosView,
  panelAvisoCorte: loadPanelAvisoCorteView,
  ubicaciones: loadUbicacionesView,
  evidenciaVolanteo: loadEvidenciaVolanteoView,
  autoimg: loadAutoIMGView,
  fichasTecnicas: loadFichasTecnicasView,
  design: loadDesignView,
};

function prefetchView(tab: TabId) {
  void VIEW_LOADERS[tab]?.();
}

const CANVAS_KEEPALIVE_MS = 60 * 1000;
function prefetchSettingsModal() {
  void import('./components/settings/SettingsModal');
}

function prefetchCanvasView() {
  void loadCanvasView();
}

function isPetMascotEnabled(): boolean {
  try {
    return localStorage.getItem('petdex_enabled') === 'true';
  } catch {
    return false;
  }
}

type ViewComponent = React.ComponentType<{ active?: boolean }>;
const VIEWS: Record<TabId, ViewComponent | React.LazyExoticComponent<ViewComponent>> = {
  espacios: EspaciosView,
  convert: ConversionView,
  formatos: FormatosView,
  sellador: SelladorView,
  padron: PadronView,
  volantes: VolantesView,
  reportesCampo: ReportesCampoView,
  technicalReports: TechnicalReportsView,
  informesV2: InformesV2View,
  imageOptimizer: ImageOptimizerView,
  previewPanel: PreviewPanelView,
  canvas: CanvasView,
  agent: AgentView,
  complementos: ComplementosView,
  panelAvisoCorte: PanelAvisoCorteView,
  ubicaciones: UbicacionesView,
  evidenciaVolanteo: EvidenciaVolanteoView,
  autoimg: AutoIMGView,
  fichasTecnicas: FichasTecnicasView,
  design: DesignView,
};

function isElectronRenderer(): boolean {
  if (typeof window === 'undefined') return false;
  const w: unknown = window;
  if (typeof w !== 'object' || w === null || !('process' in w)) return false;
  const proc = w.process;
  if (!proc || typeof proc !== 'object' || !('type' in proc)) return false;
  return proc.type === 'renderer';
}

function ElectronOnlyNotice() {
  const isElectron = isElectronRenderer();
  const hasAPI = typeof window !== 'undefined' && !!window.electronAPI;

  return (
    <main className="flex h-screen w-screen items-center justify-center bg-[var(--bg-base)] px-6 text-[var(--text-primary)]">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold">Abre Antares desde la aplicacion de escritorio</h1>
        <p className="mt-3 text-base text-[var(--text-secondary)]">
          Esta interfaz necesita el puente de Electron para comunicarse con el backend.
        </p>
        <div className="mt-6 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] p-4 text-left text-sm font-mono">
          <div className="mb-2 font-sans font-semibold text-[var(--text-primary)]">Diagnóstico:</div>
          <div>
            Es Electron:{' '}
            <span className={isElectron ? 'text-[var(--accent-green)]' : 'text-[var(--accent-red)]'}>
              {isElectron ? 'Sí' : 'No'}
            </span>
          </div>
          <div>
            electronAPI:{' '}
            <span className={hasAPI ? 'text-[var(--accent-green)]' : 'text-[var(--accent-red)]'}>
              {hasAPI ? 'Disponible' : 'No disponible'}
            </span>
          </div>
          <div className="mt-2 text-[var(--text-muted)]">
            {isElectron && !hasAPI && 'El preload script no se ejecutó correctamente.'}
            {!isElectron && 'Abriendo desde navegador, no desde Electron.'}
          </div>
        </div>
      </div>
    </main>
  );
}

const CLOUD_AUTH_TABS = new Set<TabId>(['espacios']);

function AuthGate() {
  if (!window.electronAPI) {
    return <ElectronOnlyNotice />;
  }

  return <AppContent />;
}

function isProactiveAttention(method: string, params: unknown) {
  return method === 'agent.changed' && !!params && typeof params === 'object'
    && 'proactive' in params && params.proactive === true && 'attention' in params && params.attention === true;
}

function isRendererToolNotification(method: string, params: unknown): params is Record<string, unknown> {
  return method === 'agent.renderer-tool' && !!params && typeof params === 'object';
}

function AppContent() {
  const { addToast } = useToast();
  const { user, loading: authLoading } = useAuth();
  useTranscriptCacheOwner(user);
  const [activeTab, setActiveTab] = useState<TabId>(DEFAULT_TAB);
  const [canvasMounted, setCanvasMounted] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [settingsAnimateEntry, setSettingsAnimateEntry] = useState(true);
  const [settingsSection, setSettingsSection] = useState<ConfigSectionId>('appearance');
  const [petEnabled, setPetEnabled] = useState(isPetMascotEnabled);
  const stickyNotesEnabled = usePluginEnabled('sticky-notes');
  const agentSessionsAtEntry = useRef<ReturnType<typeof agentApi.agentSessionsList> | undefined>(undefined);
  const getInitialAgentSessions = useCallback(() => agentSessionsAtEntry.current, []);

  const handleTabChange = useCallback((tab: TabId) => {
    if (tab !== 'agent') {
      agentSessionsAtEntry.current = undefined;
    } else if (!agentSessionsAtEntry.current) {
      agentSessionsAtEntry.current = agentApi.agentSessionsList(true);
      void agentSessionsAtEntry.current.catch(() => {});
    }
    startTransition(() => {
      if (tab === 'canvas') setCanvasMounted(true);
      setActiveTab(tab);
    });
  }, []);
  const openSettings = useCallback((section: ConfigSectionId, animateEntry?: boolean) => {
    prefetchSettingsModal();
    setSettingsSection(section);
    setSettingsAnimateEntry(animateEntry !== false);
    setSettingsMounted(true);
    setSettingsOpen(true);
  }, []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const openAppearanceSettings = useCallback(() => openSettings('appearance'), [openSettings]);
  const openProvidersSection = useCallback(() => openSettings('providers'), [openSettings]);
  const openAgentModule = useCallback(
    (module: string, id?: string) => {
      const tab = module === 'conversion' ? 'convert' : module;
      if (!TAB_DEFINITIONS.some((item) => item.id === tab)) return;
      if (id) sessionStorage.setItem(`agent:open:${tab}`, id);
      handleTabChange(tab as TabId);
      window.dispatchEvent(new CustomEvent('agent:open-module', { detail: { module: tab, id } }));
    },
    [handleTabChange],
  );

  const agentActive = activeTab === 'agent';
  useEffect(() => {
    if (agentActive) return;
    void agentApi.agentBrowser('bounds', { bounds: null }).catch((err) => {
      reportFrontendError({
        kind: 'api_error',
        view: 'app:agentBrowser.hide',
        name: err instanceof Error ? err.name : 'AgentBrowserHideError',
        message: errorMessage(err, 'No se pudo retirar la vista del navegador del agente'),
      });
    });
  }, [agentActive]);

  useEffect(() => {
    if (!canvasMounted || activeTab === 'canvas') return;
    const t = window.setTimeout(() => setCanvasMounted(false), CANVAS_KEEPALIVE_MS);
    return () => window.clearTimeout(t);
  }, [activeTab, canvasMounted]);

  useEffect(() => {
    return onNotify(async (method, params) => {
      if (isProactiveAttention(method, params)) {
        addToast({ message: 'Tienes novedades en Tareas de los Bots.', type: 'info' });
        return;
      }
      if (isRendererToolNotification(method, params)) {
        const request = params;
        if (typeof request.id !== 'string' || typeof request.method !== 'string') return;
        try {
          const { executeRendererTool } = await import('./components/agent/rendererTools');
          const result = await executeRendererTool(request.method, (request.params || {}) as Record<string, unknown>);
          await agentApi.agentRendererResult(request.id, result);
        } catch (err) {
          await agentApi
            .agentRendererResult(
              request.id,
              undefined,
              errorMessage(err, 'No se pudo ejecutar la función'),
              err instanceof Error && err.name === 'AgentEffectUncertainError',
            )
            .catch(() => {});
        }
        return;
      }
      if (method !== 'app.flush-canvas-before-quit') return;
      if (hasCanvasFlushOwner()) return;
      try {
        await acknowledgeCanvasFlush();
      } catch (err) {
        reportFrontendError({
          kind: 'app_error',
          view: 'app:canvas-quit-flush',
          name: err instanceof Error ? err.name : 'CanvasFlushAckError',
          message: errorMessage(err, String(err)),
        });
      }
    });
  }, [addToast]);

  useEffect(() => {
    if (import.meta.env.MODE === 'test') return;
    const tasks = [
      ...TAB_DEFINITIONS.map((tab) => VIEW_LOADERS[tab.id]),
      prefetchCanvasView,
      prefetchSettingsModal,
    ];
    return runStaggeredIdle(tasks, 2000);
  }, []);

  useEffect(() => bootThemeFromBackend(api.getTheme), []);

  useEffect(() => {
    if (import.meta.env.MODE === 'test') return;
    const run = () => {
      void import('./components/ubicaciones/useUbicacionesApiKeys')
        .then((m) => m.migratePlaintextApiKeys())
        .catch(() => {});
    };
    const ric = window.requestIdleCallback?.bind(window);
    if (ric) {
      const id = ric(run, { timeout: 5000 });
      return () => window.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(run, 2000);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => {
    const sync = () => setPetEnabled(isPetMascotEnabled());
    window.addEventListener('petdex-config-changed', sync);
    return () => window.removeEventListener('petdex-config-changed', sync);
  }, []);

  useKeyboardShortcut('e', () => handleTabChange('espacios'), { ctrl: true, shift: true, preventDefault: true });
  useKeyboardShortcut('1', () => handleTabChange('convert'), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('3', () => handleTabChange('formatos'), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('s', () => handleTabChange('sellador'), { ctrl: true, shift: true, preventDefault: true });
  useKeyboardShortcut('4', () => handleTabChange('padron'), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('5', () => handleTabChange('volantes'), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('6', () => openSettings('history', false), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('7', () => openSettings('appearance', false), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('8', () => handleTabChange('reportesCampo'), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('9', () => handleTabChange('imageOptimizer'), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('0', () => handleTabChange('previewPanel'), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('c', () => handleTabChange('canvas'), { ctrl: true, alt: true, preventDefault: true });
  useKeyboardShortcut('2', () => handleTabChange('panelAvisoCorte'), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('u', () => handleTabChange('ubicaciones'), { ctrl: true, preventDefault: true });
  useKeyboardShortcut('v', () => handleTabChange('evidenciaVolanteo'), {
    ctrl: true,
    shift: true,
    preventDefault: true,
  });
  useKeyboardShortcut('a', () => handleTabChange('autoimg'), { ctrl: true, shift: true, preventDefault: true });
  useKeyboardShortcut('f', () => handleTabChange('fichasTecnicas'), { ctrl: true, shift: true, preventDefault: true });
  useKeyboardShortcut('i', () => handleTabChange('technicalReports'), {
    ctrl: true,
    shift: true,
    preventDefault: true,
  });
  useKeyboardShortcut('j', () => handleTabChange('informesV2'), { ctrl: true, shift: true, preventDefault: true });
  useKeyboardShortcut('g', () => handleTabChange('design'), { ctrl: true, shift: true, preventDefault: true });
  useKeyboardShortcut('d', () => openSettings('petdex', false), { ctrl: true, shift: true, preventDefault: true });

  useEffect(() => {
    return subscribeHistoryReexecute(() => {
      agentSessionsAtEntry.current = undefined;
      setActiveTab('convert');
      setSettingsOpen(false);
    });
  }, []);

  const keepAliveOrder = useKeepAliveViews(activeTab);
  const needsCloudAuth = CLOUD_AUTH_TABS.has(activeTab);
  const cloudAuthBlocked = needsCloudAuth && !user;
  const isFullBleed = FULL_BLEED_TABS.has(activeTab);
  const showCanvas = activeTab === 'canvas';
  const ActiveView = showCanvas || KEEP_ALIVE_VIEWS.has(activeTab) ? null : VIEWS[activeTab];
  const CanvasKeepAlive = VIEWS.canvas;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-base)] text-[var(--text-primary)]">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <Sidebar
          activeTab={activeTab}
          onTabChange={handleTabChange}
          onPrefetchTab={prefetchView}
          onOpenSettings={openAppearanceSettings}
        >
          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <main className="flex-1 overflow-hidden relative">
              {cloudAuthBlocked ? (
                authLoading ? (
                  <EspaciosAuthSkeleton />
                ) : (
                  <Suspense fallback={<EspaciosAuthSkeleton />}>
                    <LoginScreen />
                  </Suspense>
                )
              ) : (
                <Suspense
                  fallback={
                    <div className="loading-reveal flex h-full items-center justify-center text-base text-[var(--text-muted)]">
                      Cargando...
                    </div>
                  }
                >
                  {canvasMounted && (
                    <div
                      data-testid="canvas-keep-alive"
                      className={`h-full min-h-0 overflow-hidden ${showCanvas ? '' : 'hidden'}`}
                      aria-hidden={!showCanvas}
                      inert={!showCanvas ? true : undefined}
                    >
                      <ErrorBoundary view="canvas">
                        <CanvasKeepAlive active={showCanvas} />
                      </ErrorBoundary>
                    </div>
                  )}
                  {[...KEEP_ALIVE_VIEWS].map((tab) => {
                    if (tab !== activeTab && !keepAliveOrder.includes(tab)) return null;
                    const isActive = tab === activeTab;
                    const KeepAliveView = VIEWS[tab];
                    return (
                      <div
                        key={tab}
                        data-testid={`keep-alive-${tab}`}
                        className={`h-full min-h-0 ${FULL_BLEED_TABS.has(tab) ? 'overflow-hidden' : 'overflow-y-auto px-6 py-4 [scrollbar-gutter:stable]'} ${isActive ? '' : 'hidden'}`}
                        aria-hidden={!isActive}
                        inert={!isActive ? true : undefined}
                      >
                        <ErrorBoundary view={tab}>
                          <KeepAliveView active={isActive} />
                        </ErrorBoundary>
                      </div>
                    );
                  })}
                  {ActiveView && (
                    <div className={`h-full min-h-0 ${isFullBleed ? 'overflow-hidden' : 'overflow-y-auto px-6 py-4 [scrollbar-gutter:stable]'}`}>
                      <ErrorBoundary key={activeTab} view={activeTab}>
                        {activeTab === 'agent' ? (
                          <AgentView
                            getInitialSessions={getInitialAgentSessions}
                            onConfigureProvider={openProvidersSection}
                            onOpenModule={openAgentModule}
                          />
                        ) : (
                          <ActiveView />
                        )}
                      </ErrorBoundary>
                    </div>
                  )}
                </Suspense>
              )}
            </main>
          </div>
        </Sidebar>
      </div>
      {settingsMounted && (
        <Suspense fallback={null}>
          <SettingsModal
            isOpen={settingsOpen}
            animateEntry={settingsAnimateEntry}
            section={settingsSection}
            onSectionChange={setSettingsSection}
            onClose={closeSettings}
          />
        </Suspense>
      )}
      <Dialog />
      <ToastContainer />
      {petEnabled && (
        <Suspense fallback={null}>
          <PetMascot />
        </Suspense>
      )}
      {stickyNotesEnabled && (
        <Suspense fallback={null}>
          <StickyNotesLayer />
        </Suspense>
      )}
    </div>
  );
}

function App() {
  return (
    <ErrorBoundary view="app">
      <ToastProvider>
        <DialogProvider>
          <AuthProvider>
            <AuthGate />
          </AuthProvider>
        </DialogProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}

export default App;
