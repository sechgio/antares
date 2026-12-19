import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ClipboardList,
  FolderOpen,
  LayoutDashboard,
  ScrollText,
  Table2,
  Tag,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { api, onNotify } from '../../api';
import type { ArrastreEntry, AutoImgFolder, AutoImgStatus, AutoImgTab } from './types';
import GoogleAuthPanel from './components/GoogleAuthPanel';
import GoogleDrivePanel from './components/GoogleDrivePanel';
import BdImgTable from './components/BdImgTable';
import FolderMgmt from './components/FolderMgmt';
import RenameExportPanel from './components/RenameExportPanel';
import SyncPanel from './components/SyncPanel';
import SyncActions from './components/SyncActions';
import LogsViewer from './components/LogsViewer';
import ArrastreViewer from './components/ArrastreViewer';
import AutoImgSidebarHeader from './components/AutoImgSidebarHeader';
import { SidebarShell } from './components/shared';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import Button from '@/components/ui/Button';
import { errorMessage } from '@/utils/errors';
import { useLocalStorageState } from '@/hooks/useLocalStorageState';

const GOOGLE_CONNECTED_HINT_KEY = 'antares_autoimg_google_connected';

const TABS: { id: AutoImgTab; label: string; icon: LucideIcon; hint: string }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, hint: 'Resumen y sync' },
  { id: 'bdimg', label: 'Padrón', icon: Table2, hint: 'BD_IMG' },
  { id: 'arrastre', label: 'Arrastre', icon: ClipboardList, hint: 'Casos manuales' },
  { id: 'carpetas', label: 'Carpetas', icon: FolderOpen, hint: 'Fuentes Drive' },
  { id: 'renombrar', label: 'Renombrar', icon: Tag, hint: 'NIS → SGIO en carpeta destino' },
  { id: 'logs', label: 'Logs', icon: ScrollText, hint: 'Historial' },
];



export default function AutoIMGApp() {
  const [activeTab, setActiveTab] = useState<AutoImgTab>('dashboard');
  const [status, setStatus] = useState<AutoImgStatus | null>(null);
  const [bdRows, setBdRows] = useState<string[][]>([]);
  const [logRows, setLogRows] = useState<string[][]>([]);
  const [folders, setFolders] = useState<AutoImgFolder[]>([]);
  const [arrastre, setArrastre] = useState<ArrastreEntry[]>([]);
  const [googleConnected, setGoogleConnected] = useLocalStorageState<boolean>(GOOGLE_CONNECTED_HINT_KEY, {
    parse: (raw) => raw === 'true',
    fallback: false,
    serialize: (value) => String(value),
  });
  const [bootstrapError, setBootstrapError] = useState('');
  const [globalError, setGlobalError] = useState('');
  const [syncStatus, setSyncStatus] = useState<{ error?: string; result?: string }>({});
  const bootstrapRequestRef = useRef(0);
  const bootstrapPromiseRef = useRef<Promise<void> | null>(null);

  const loadBootstrap = useCallback((refresh = true) => {
    if (bootstrapPromiseRef.current) return bootstrapPromiseRef.current;

    const requestId = ++bootstrapRequestRef.current;
    const request = (async () => {
      try {
        const data = await api.autoimgBootstrap(refresh);
        if (requestId !== bootstrapRequestRef.current) return;
        setStatus({
          connected: data.connected,
          sheetName: data.sheetName,
          sheetId: data.sheetId,
          sheetLinked: data.sheetLinked,
          lastSync: data.lastSync,
          autoSync: data.autoSync,
          totalNis: data.totalNis,
          completos: data.completos,
          faltantes: data.faltantes,
          sobrantes: data.sobrantes,
          sinSgio: data.sinSgio,
          carpetasActivas: data.carpetasActivas,
        });
        setBdRows(data.bdRows);
        setLogRows(data.logRows);
        setFolders(data.folders);
        setArrastre(data.arrastre);
        setGoogleConnected(data.connected);
        if (data.error) {
          setBootstrapError(data.error);
        } else {
          setBootstrapError('');
        }
      } catch (e) {
        if (requestId !== bootstrapRequestRef.current) return;
        setStatus(null);
        const msg = errorMessage(e, 'Error al cargar AutoIMG');
        setBootstrapError(msg);
        if (/expiró|revocad|Conectar con Google|invalid_grant|No autenticado/i.test(msg)) {
          setGoogleConnected(false);
        }
      }
    })();
    const trackedRequest = request.finally(() => {
      if (bootstrapPromiseRef.current === trackedRequest) {
        bootstrapPromiseRef.current = null;
      }
    });
    bootstrapPromiseRef.current = trackedRequest;
    return trackedRequest;
  }, []);

  const refreshAfterFolderChange = useCallback(async (nextFolders?: AutoImgFolder[]) => {
    if (nextFolders) {
      setFolders(nextFolders);
      setStatus((current) => current
        ? { ...current, carpetasActivas: nextFolders.filter((folder) => folder.activo).length }
        : current);
      return;
    }
    try {
      const res = await api.autoimgFoldersList(true);
      setFolders(res.folders);
      setStatus(await api.autoimgStatus());
      setGlobalError('');
    } catch {
      setGlobalError('No se pudieron actualizar las carpetas y su estado.');
    }
  }, []);

  const refreshLogs = useCallback(async () => {
    const res = await api.autoimgLogsList(true);
    setLogRows(res.values);
  }, []);

  const refreshArrastre = useCallback(async () => {
    const res = await api.autoimgArrastreList(true);
    setArrastre(res.entries);
  }, []);

  useEffect(() => {
    loadBootstrap(true);
  }, [loadBootstrap]);

  useEffect(() => {
    return onNotify((method, params) => {
      if (method === 'autoimg.error' && params && typeof params === 'object') {
        const p = params as Record<string, unknown>;
        setGlobalError(String(p.detail || p.code || 'Error de AutoIMG'));
      }
      if (method === 'autoimg.sync.from_complete') {
        const cached = params && typeof params === 'object'
          && (params as Record<string, unknown>).cached === true;
        if (cached && status?.connected && status.sheetLinked && !bootstrapError) return;
        loadBootstrap(true);
      }
      if (
        method === 'autoimg.sync.complete'
        || method === 'autoimg.sync.from_complete'
        || method === 'autoimg.rename.complete'
      ) {
        setGlobalError('');
      }
    });
  }, [loadBootstrap, status, bootstrapError]);

  const handleSynced = useCallback(() => {
    loadBootstrap(true);
  }, [loadBootstrap]);

  const handleAuthChange = useCallback((connected: boolean) => {
    setGoogleConnected(connected);
    if (connected) {
      loadBootstrap(true);
    } else {
      setStatus(null);
      setBdRows([]);
      setLogRows([]);
      setFolders([]);
      setArrastre([]);
    }
  }, [loadBootstrap]);

  const handleSheetLinked = useCallback(() => {
    loadBootstrap(true);
  }, [loadBootstrap]);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-base)]" data-surface="autoimg">
      <div className="flex shrink-0 flex-col border-b md:h-12 md:flex-row border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-surface)_80%,transparent)]">
        <div className="flex min-w-0 shrink-0 items-center px-3 py-2 md:w-[280px] md:min-w-[240px] md:border-r md:border-[var(--border-subtle)] md:px-4 md:py-0">
          <AutoImgSidebarHeader
            connected={!!status?.connected || googleConnected}
            sheetName={status?.sheetName}
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-center md:flex-nowrap">
          <nav
            className="flex min-w-0 flex-1 basis-full items-center gap-1 overflow-x-auto px-3 md:basis-auto"
            aria-label="Secciones de AutoIMG"
          >
            {TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              const Icon = tab.icon;
              return (
                <WithHoverTooltip key={tab.id} label={tab.hint} placement="bottom">
                  <Button variant="none" size="none"
                    onClick={() => setActiveTab(tab.id)}
                    className={`relative flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${
                      isActive
                        ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-medium)]'
                        : 'text-[var(--text-muted)] hover:bg-[color:color-mix(in_srgb,var(--bg-elevated)_50%,transparent)] hover:text-[var(--text-secondary)]'
                    }`}
                  >
                    <Icon
                      size={14}
                      strokeWidth={isActive ? 2 : 1.75}
                      className={isActive ? 'text-[var(--accent-primary-hover)]' : ''}
                    />
                    {tab.label}
                  </Button>
                </WithHoverTooltip>
              );
            })}
          </nav>
          <SyncPanel
            autoSync={status?.autoSync ?? false}
            onAutoSyncChange={(enabled) => setStatus((s) => (s ? { ...s, autoSync: enabled } : s))}
            lastSync={status?.lastSync}
            sheetName={status?.sheetName}
            total={status?.totalNis}
            completos={status?.completos}
            faltantes={status?.faltantes}
            sobrantes={status?.sobrantes}
            sinSgio={status?.sinSgio}
            statusMessage={syncStatus}
          />
          <SyncActions
            onSynced={handleSynced}
            onStatus={setSyncStatus}
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
        <aside className="flex min-w-0 shrink-0 flex-col border-b border-[var(--border-subtle)] md:w-[280px] md:min-w-[240px] md:border-b-0 md:border-r">
          <div className="flex-1 overflow-y-auto px-3 py-4">
            <SidebarShell title="Conexión">
              <GoogleAuthPanel
                onAuthChange={handleAuthChange}
                onSheetLinked={handleSheetLinked}
                initialConnected={googleConnected}
              />
              <GoogleDrivePanel
                googleConnected={googleConnected}
                onFolderAdded={refreshAfterFolderChange}
              />
            </SidebarShell>
          </div>
        </aside>

        <main className="h-[min(75dvh,42rem)] min-h-80 min-w-0 shrink-0 overflow-hidden p-3 md:h-auto md:min-h-0 md:flex-1 md:p-5">
          {(bootstrapError || globalError) && (
            <div className="mb-4 rounded-xl border border-[color-mix(in_srgb,var(--accent-red)_25%,transparent)] bg-[color-mix(in_srgb,var(--accent-red)_8%,transparent)] px-3.5 py-2.5 text-xs text-[var(--accent-red)]">
              {bootstrapError || globalError}
            </div>
          )}
          {activeTab === 'dashboard' && (
            <div className="h-full min-h-0 overflow-hidden">
              <BdImgTable rows={bdRows} />
            </div>
          )}
          {activeTab === 'bdimg' && (
            <div className="h-full">
              <BdImgTable rows={bdRows} />
            </div>
          )}
          {activeTab === 'arrastre' && (
            <div className="h-full">
              <ArrastreViewer entries={arrastre} onRefresh={refreshArrastre} />
            </div>
          )}
          {activeTab === 'carpetas' && (
            <FolderMgmt folders={folders} onFoldersChange={refreshAfterFolderChange} />
          )}
          {activeTab === 'renombrar' && (
            <RenameExportPanel onDone={() => loadBootstrap(true)} />
          )}
          {activeTab === 'logs' && (
            <div className="h-full">
              <LogsViewer rows={logRows} onRefresh={refreshLogs} />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
