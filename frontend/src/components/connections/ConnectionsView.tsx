import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertCircle, ChevronRight, LoaderCircle, Plus } from 'lucide-react';
import catalog from '../../../../shared/connections-catalog.json';
import { onNotify } from '../../api';
import { connectionsApi, type ConnectionCategory, type ConnectionProviderSpec } from '../../api/connectionsApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import { useDialog } from '../../hooks/useDialog';
import ConnectionDetail, { type ConnectOutcome } from './ConnectionDetail';
import McpServerDialog from './McpServerDialog';
import McpServersView from './McpServersView';
import { ProviderIcon } from './connectionIcons';
import {
  CATALOG_GRID,
  CATALOG_PILL,
  CATALOG_ROW,
  CATALOG_WIDTH,
  CatalogHeader,
  CatalogToolbar,
  ChipRow,
  FilterChip,
  PILL_QUIET,
  PILL_SOLID,
  RefreshButton,
  RowSkeletons,
  SearchField,
  SectionHeading,
} from '../complementos/catalogParts';

const catalogGroups = catalog.categories.map(({ id }) => ({
  count: Object.values(catalog.providers).filter((provider) => provider.category === id).length,
  heading: true,
})).filter((group) => group.count > 0);

function visibleCategories(loading: boolean, categories: ConnectionCategory[], providers: ConnectionProviderSpec[]) {
  if (loading) return catalog.categories;
  return categories.filter((c) => providers.some((p) => p.category === c.id));
}

type Filter = 'all' | 'connected' | `category:${string}`;

interface Props {
  detailId: string | null;
  onDetailChange: (id: string | null) => void;
  onProvidersChange?: (providers: ConnectionProviderSpec[]) => void;
}

function stateLabel(p: ConnectionProviderSpec): string {
  if (p.connected) return 'Conectada';
  return p.state === 'missing_scopes'
    ? 'Faltan permisos'
    : p.state === 'reauth_required'
      ? 'Volver a conectar'
      : p.state === 'unavailable'
        ? 'Sin verificar'
        : p.state === 'connecting'
          ? 'Conectando…'
          : 'Conectar';
}

type RowTone = 'connected' | 'attention' | 'idle';
type RowAction = 'manage' | 'connect' | 'setup' | 'wait';

function rowView(p: ConnectionProviderSpec, connecting?: boolean): { tone: RowTone; status: string | null; label: string; action: RowAction } {
  if (p.connected) return { tone: 'connected', status: p.account || 'Conectada', label: 'Gestionar', action: 'manage' };
  const attention = p.health ? p.health === 'needs_auth' : p.state === 'missing_scopes' || p.state === 'reauth_required';
  const tone: RowTone = attention ? 'attention' : 'idle';
  if (connecting) return { tone, status: 'Termina en el navegador', label: 'Esperando…', action: 'wait' };
  if (!p.configured) return { tone, status: null, label: 'Configurar', action: 'setup' };
  if (attention) return { tone, status: stateLabel(p), label: 'Reconectar', action: 'connect' };
  return { tone, status: null, label: 'Conectar', action: 'connect' };
}

const STATUS_TONE: Record<RowTone, string> = {
  connected: 'text-[var(--text-muted)]',
  attention: 'text-[var(--accent-yellow)]',
  idle: 'text-[var(--text-muted)]',
};
const PILL_TONE: Record<RowTone, string> = {
  connected: PILL_QUIET,
  attention: `${PILL_SOLID} !text-[var(--accent-yellow)]`,
  idle: PILL_SOLID,
};
const STATUS_MARK: Record<RowTone, ReactNode> = {
  connected: <span className="size-1.5 shrink-0 rounded-full bg-[var(--accent-green)]" aria-hidden />,
  attention: <AlertCircle size={12} className="shrink-0" aria-hidden />,
  idle: null,
};

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]';

function Row({
  p,
  connecting,
  onOpen,
  onConnect,
}: {
  p: ConnectionProviderSpec;
  connecting?: boolean;
  onOpen: (p: ConnectionProviderSpec) => void;
  onConnect: (p: ConnectionProviderSpec) => void;
}) {
  const { tone, status, label, action } = rowView(p, connecting);
  return (
    <div className={CATALOG_ROW}>
      <button type="button" onClick={() => onOpen(p)} title={p.description}
        className={`flex min-w-0 flex-1 items-center gap-3.5 rounded-lg text-left ${FOCUS}`}>
        <span className="relative shrink-0">
          <ProviderIcon providerId={p.id} label={p.label} size={40} />
          {p.connected && (
            <span className="absolute -bottom-1 -right-1 size-3.5 rounded-full bg-[var(--accent-green)] ring-2 ring-[var(--bg-base)]" aria-hidden />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-semibold leading-snug text-[var(--text-primary)]">{p.label}</span>
          <span className={`mt-0.5 flex items-center gap-1.5 truncate text-xs ${STATUS_TONE[tone]}`}>
            {STATUS_MARK[tone]}
            <span className="truncate">{status ?? p.description}</span>
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label={`${label} ${p.label}`}
        onClick={() => (action === 'connect' ? onConnect(p) : onOpen(p))}
        className={`group ${CATALOG_PILL} ${PILL_TONE[tone]} gap-1.5 ${FOCUS}`}
      >
        {action === 'wait' && <LoaderCircle size={13} className="animate-spin" aria-hidden />}
        {label}
      </button>
    </div>
  );
}

function ConnectedSummary({ connected, onClick }: { connected: ConnectionProviderSpec[]; onClick: () => void }) {
  if (!connected.length) return null;
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-8 shrink-0 items-center gap-2 rounded-full pl-1.5 pr-2 text-sm text-[var(--text-secondary)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] active:scale-[0.97]"
    >
      <span className="hidden -space-x-1.5 sm:flex" aria-hidden>
        {connected.slice(0, 4).map((p) => (
          <span key={p.id} className="rounded-md ring-2 ring-[var(--bg-base)]">
            <ProviderIcon providerId={p.id} label={p.label} size={20} />
          </span>
        ))}
      </span>
      <span className="tabular-nums">
        {connected.length} {connected.length === 1 ? 'conectado' : 'conectados'}
      </span>
      <ChevronRight size={14} aria-hidden />
    </button>
  );
}

function emptyMessage(hasProviders: boolean, query: string): string {
  if (!hasProviders) return 'No hay complementos configurados en el catálogo.';
  return query ? `Sin resultados para «${query}».` : 'Todavía no hay complementos conectados.';
}

export default function ConnectionsView({ detailId, onDetailChange, onProvidersChange }: Props) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [providers, setProviders] = useState<ConnectionProviderSpec[]>([]);
  const [categories, setCategories] = useState<ConnectionCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [awaitingId, setAwaitingId] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ id: string; result: ConnectOutcome } | null>(null);
  const [addingServer, setAddingServer] = useState(false);
  const [serversKey, setServersKey] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');

  const refresh = useCallback(async () => {
    try {
      const res = await connectionsApi.connectionsProviders();
      setProviders(res.providers);
      setCategories(res.categories);
      onProvidersChange?.(res.providers);
      setAwaitingId((id) => {
        if (!id || !res.providers.some((p) => p.id === id && p.connected)) return id;
        setOutcome({ id, result: { kind: 'done' } });
        return null;
      });
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudieron cargar los complementos'), type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [addToast, onProvidersChange]);

  useEffect(() => {
    void refresh();
    const off = onNotify((method, params) => {
      if (method !== 'connections.changed') return;
      const payload = (params ?? {}) as { error?: string; provider?: string };
      if (payload.error) {
        const failed = payload.provider;
        if (failed) {
          setAwaitingId((id) => (id === failed ? null : id));
          setOutcome({ id: failed, result: { kind: 'failed', error: payload.error } });
        } else {
          addToast({ message: payload.error, type: 'error' });
        }
      }
      void refresh();
    });
    return off;
  }, [refresh, addToast]);

  const reload = async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  };

  const saveCreds = async (p: ConnectionProviderSpec, creds: { clientId: string; clientSecret: string }) => {
    try {
      await connectionsApi.connectionsOauthConfigSave({
        provider: p.id,
        client_id: creds.clientId.trim(),
        client_secret: creds.clientSecret.trim() || undefined,
      });
      addToast({ message: `Credenciales de ${p.label} guardadas cifradas`, type: 'success' });
      await refresh();
      return true;
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudieron guardar las credenciales'), type: 'error' });
      return false;
    }
  };

  const connect = async (p: ConnectionProviderSpec, enableMail = false) => {
    if (enableMail) {
      const ok = await confirm({
        title: `Activar borradores y envío en ${p.label}`,
        description: `Se abrirá el navegador para conceder estos permisos: ${(p.mail_scopes ?? []).join(', ')}. `
          + 'El agente podrá preparar y enviar correos en tu nombre.',
        confirmLabel: 'Abrir navegador y autorizar',
        cancelLabel: 'Cancelar',
      });
      if (!ok) return;
    }
    onDetailChange(p.id);
    setOutcome(null);
    setAuthUrl(null);
    setConnecting(p.id);
    try {
      if (enableMail) await connectionsApi.connectionsMailEnable(p.id, true);
      else setAuthUrl((await connectionsApi.connectionsConnect(p.id))?.url ?? null);
      setAwaitingId(p.id);
    } catch (err) {
      setOutcome({ id: p.id, result: { kind: 'failed', error: errorMessage(err, `No se pudo iniciar la conexión con ${p.label}`) } });
    } finally {
      setConnecting(null);
    }
  };

  const disconnect = async (p: ConnectionProviderSpec) => {
    const ok = await confirm({
      title: `Desconectar ${p.label}`,
      description: `Se eliminarán los tokens de ${p.label} guardados en este equipo.`,
      confirmLabel: 'Desconectar',
      type: 'destructive',
    });
    if (!ok) return;
    try {
      await connectionsApi.connectionsDisconnect(p.id);
      addToast({ message: `${p.label} desconectado`, type: 'success' });
      await refresh();
    } catch (err) {
      addToast({ message: errorMessage(err, `No se pudo desconectar ${p.label}`), type: 'error' });
    }
  };

  const cancel = async (p: ConnectionProviderSpec) => {
    try {
      await connectionsApi.connectionsCancel(p.id);
      setAwaitingId((id) => (id === p.id ? null : id));
    } catch {
      addToast({ type: 'error', message: 'No se pudo confirmar la cancelación de la conexión.' });
    } finally {
      await refresh();
    }
  };

  const connected = providers.filter((p) => p.connected);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const category = filter.startsWith('category:') ? filter.slice('category:'.length) : null;
    const visible = providers.filter((p) => {
      if (filter === 'connected' && !p.connected) return false;
      if (category !== null && (p.category || '') !== category) return false;
      if (!q) return true;
      return `${p.label} ${p.description}`.toLowerCase().includes(q);
    });
    const byCat = new Map<string, ConnectionProviderSpec[]>();
    for (const p of visible) {
      const key = p.category || '';
      const list = byCat.get(key) ?? [];
      list.push(p);
      byCat.set(key, list);
    }
    const ordered: { id: string; label: string; items: ConnectionProviderSpec[] }[] = [];
    for (const c of categories) {
      const items = byCat.get(c.id);
      if (items?.length) ordered.push({ id: c.id, label: c.label, items });
    }
    const rest = [...byCat.keys()].filter((k) => !categories.some((c) => c.id === k));
    for (const k of rest) {
      const items = byCat.get(k);
      if (items?.length) ordered.push({ id: k || 'otras', label: 'Otras', items });
    }
    return ordered;
  }, [providers, categories, filter, search]);

  const usedCategories = visibleCategories(loading, categories, providers);
  const detail = providers.find((p) => p.id === detailId) ?? null;

  return (
    <div className="relative h-full">
      <div className="custom-scrollbar h-full overflow-y-auto">
        <div className={CATALOG_WIDTH}>
          <CatalogToolbar>
            <CatalogHeader
              title="Complementos"
              subtitle="Conecta tus aplicaciones para que el agente trabaje con ellas."
              action={<ConnectedSummary connected={connected} onClick={() => setFilter('connected')} />}
            />

            <div className="mt-3 flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
              <div className="flex min-w-0 flex-1 max-sm:basis-full">
                <SearchField value={search} onChange={setSearch} label="Buscar complementos" />
              </div>
              <button
                type="button"
                onClick={() => setAddingServer(true)}
                className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3.5 text-sm font-medium text-[var(--text-secondary)] transition-[color,background-color,transform] duration-150 hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] active:scale-[0.97]"
              >
                <Plus size={15} aria-hidden />
                Añadir por URL
              </button>
              <RefreshButton busy={refreshing} label="Actualizar complementos" onClick={() => void reload()} />
            </div>

            <ChipRow label="Filtrar complementos">
              <FilterChip active={filter === 'all'} onClick={() => setFilter('all')}>Todos</FilterChip>
              <FilterChip active={filter === 'connected'} onClick={() => setFilter('connected')}>Conectados</FilterChip>
              {usedCategories.map((c) => (
                <FilterChip key={c.id} active={filter === `category:${c.id}`} onClick={() => setFilter(`category:${c.id}`)}>
                  {c.label}
                </FilterChip>
              ))}
            </ChipRow>
          </CatalogToolbar>

          {loading ? (
            <RowSkeletons label="Cargando complementos" groups={catalogGroups} />
          ) : (
            <>
              {groups.map((g) => (
                <section key={g.id} aria-label={g.label} className="mt-4">
                  <SectionHeading>{g.label}</SectionHeading>
                  <div className={CATALOG_GRID}>
                    {g.items.map((p) => (
                      <Row
                        key={p.id}
                        p={p}
                        connecting={connecting === p.id || awaitingId === p.id}
                        onOpen={(prov) => onDetailChange(prov.id)}
                        onConnect={(prov) => void connect(prov)}
                      />
                    ))}
                  </div>
                </section>
              ))}

              {!groups.length && (
                <p className="mt-12 text-center text-base text-[var(--text-muted)]">
                  {emptyMessage(providers.length > 0, search.trim())}
                </p>
              )}
            </>
          )}

          <div className="mt-6 border-t border-[var(--border-subtle)] pt-5">
            <McpServersView refreshKey={serversKey} onAdd={() => setAddingServer(true)} />
          </div>
        </div>
      </div>

      {detail && (
        <ConnectionDetail
          provider={detail}
          connecting={connecting === detail.id || awaitingId === detail.id}
          authUrl={awaitingId === detail.id ? authUrl : null}
          outcome={outcome?.id === detail.id ? outcome.result : null}
          onDismissOutcome={() => setOutcome(null)}
          onConnect={(p, enableMail) => void connect(p, enableMail)}
          onDisableMail={async (p) => {
            try { await connectionsApi.connectionsMailEnable(p.id, false); }
            catch { addToast({ message: 'No se pudo desactivar el correo', type: 'error' }); }
          }}
          onCancel={(p) => void cancel(p)}
          onDisconnect={(p) => void disconnect(p)}
          onSaveCreds={saveCreds}
          onClose={() => { setOutcome(null); onDetailChange(null); }}
        />
      )}
      {addingServer && (
        <McpServerDialog onClose={() => setAddingServer(false)} onAdded={() => setServersKey((k) => k + 1)} />
      )}
    </div>
  );
}
