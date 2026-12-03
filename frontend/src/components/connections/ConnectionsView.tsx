import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertCircle, ChevronRight } from 'lucide-react';
import { onNotify } from '../../api';
import { connectionsApi, type ConnectionCategory, type ConnectionProviderSpec } from '../../api/connectionsApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import { useDialog } from '../../hooks/useDialog';
import ConnectionDetail from './ConnectionDetail';
import McpServersView from './McpServersView';
import { ProviderIcon } from './connectionIcons';
import {
  CATALOG_GRID,
  CATALOG_PILL,
  CATALOG_ROW,
  CATALOG_WIDTH,
  CatalogHeader,
  ChipRow,
  FilterChip,
  PILL_QUIET,
  PILL_SOLID,
  RefreshButton,
  RowSkeletons,
  SearchField,
  SectionHeading,
} from '../complementos/catalogParts';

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

// Lo que dice una fila: su tono, la línea de estado bajo el nombre y la acción de la píldora.
function rowView(p: ConnectionProviderSpec, connecting?: boolean): { tone: RowTone; status: string | null; action: string } {
  if (p.connected) return { tone: 'connected', status: p.account || 'Conectada', action: 'Gestionar' };
  const attention = p.health ? p.health === 'needs_auth' : p.state === 'missing_scopes' || p.state === 'reauth_required';
  if (connecting) {
    return { tone: attention ? 'attention' : 'idle', status: 'Conectando…', action: attention ? 'Reconectar' : 'Conectando…' };
  }
  if (attention) return { tone: 'attention', status: stateLabel(p), action: 'Reconectar' };
  return { tone: 'idle', status: p.agent_tools === 'none' ? 'Sin herramientas del agente' : null, action: 'Conectar' };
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

function Row({
  p,
  connecting,
  onOpen,
}: {
  p: ConnectionProviderSpec;
  connecting?: boolean;
  onOpen: (p: ConnectionProviderSpec) => void;
}) {
  const { tone, status, action } = rowView(p, connecting);
  return (
    <button
      type="button"
      onClick={() => onOpen(p)}
      title={p.description}
      className={`group w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${CATALOG_ROW}`}
    >
      <ProviderIcon providerId={p.id} label={p.label} size={40} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-semibold leading-snug text-[var(--text-primary)]">{p.label}</span>
        {status && (
          <span className={`mt-0.5 flex items-center gap-1.5 truncate text-xs ${STATUS_TONE[tone]}`}>
            {STATUS_MARK[tone]}
            <span className="truncate">{status}</span>
          </span>
        )}
      </span>
      <span className={`${CATALOG_PILL} ${PILL_TONE[tone]}`}>{action}</span>
    </button>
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

export default function ConnectionsView({ detailId, onDetailChange, onProvidersChange }: Props) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [providers, setProviders] = useState<ConnectionProviderSpec[]>([]);
  const [categories, setCategories] = useState<ConnectionCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [awaitingId, setAwaitingId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');

  const refresh = useCallback(async () => {
    try {
      const res = await connectionsApi.connectionsProviders();
      setProviders(res.providers);
      setCategories(res.categories);
      onProvidersChange?.(res.providers);
      setAwaitingId((id) => (id && res.providers.some((p) => p.id === id && p.connected) ? null : id));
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
        addToast({ message: payload.error, type: 'error' });
        if (payload.provider) setAwaitingId((id) => (id === payload.provider ? null : id));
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
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudieron guardar las credenciales'), type: 'error' });
    }
  };

  const connect = async (p: ConnectionProviderSpec, enableMail = false) => {
    const scopes = enableMail ? [...p.scopes, ...(p.mail_scopes ?? [])] : p.scopes;
    const permissions = scopes.length ? ` Permisos solicitados: ${scopes.join(', ')}.` : '';
    const ok = await confirm({
      title: `Autorizar ${p.label}`,
      description:
        `Se abrirá tu navegador para iniciar sesión en ${p.label}.${permissions} ` +
        `Al completar el acceso volverás a Antares; los tokens se guardan cifrados en este equipo. `,
      confirmLabel: 'Abrir navegador y autorizar',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;
    setConnecting(p.id);
    try {
      if (enableMail) await connectionsApi.connectionsMailEnable(p.id, true);
      else await connectionsApi.connectionsConnect(p.id);
      setAwaitingId(p.id);
      addToast({
        message: `Se abrió el navegador para autorizar ${p.label}. Completa el acceso y vuelve aquí.`,
        type: 'success',
      });
    } catch (err) {
      addToast({ message: errorMessage(err, `No se pudo iniciar la conexión con ${p.label}`), type: 'error' });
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
    setAwaitingId((id) => (id === p.id ? null : id));
    try {
      await connectionsApi.connectionsCancel(p.id);
    } catch {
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

  const usedCategories = categories.filter((c) => providers.some((p) => p.category === c.id));
  const detail = providers.find((p) => p.id === detailId) ?? null;

  return (
    <div className="relative h-full">
      <div className="custom-scrollbar h-full overflow-y-auto">
        <div className={CATALOG_WIDTH}>
          <CatalogHeader
            title="Complementos"
            subtitle="Conecta tus aplicaciones para que el agente trabaje con ellas."
            action={<ConnectedSummary connected={connected} onClick={() => setFilter('connected')} />}
          />

          <div className="mt-5 flex items-center gap-1.5">
            <SearchField value={search} onChange={setSearch} label="Buscar complementos" />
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

          {loading ? (
            <RowSkeletons label="Cargando complementos" count={24} heading />
          ) : (
            <>
              {groups.map((g) => (
                <section key={g.id} aria-label={g.label} className="mt-7">
                  <SectionHeading>{g.label}</SectionHeading>
                  <div className={CATALOG_GRID}>
                    {g.items.map((p) => (
                      <Row
                        key={p.id}
                        p={p}
                        connecting={connecting === p.id || awaitingId === p.id}
                        onOpen={(prov) => onDetailChange(prov.id)}
                      />
                    ))}
                  </div>
                </section>
              ))}

              {!groups.length && (
                <p className="mt-12 text-center text-base text-[var(--text-muted)]">
                  {providers.length
                    ? search.trim()
                      ? `Sin resultados para «${search.trim()}».`
                      : 'Todavía no hay complementos conectados.'
                    : 'No hay complementos configurados en el catálogo.'}
                </p>
              )}
            </>
          )}

          <div className="mt-10 border-t border-[var(--border-subtle)] pt-7">
            <McpServersView />
          </div>
        </div>
      </div>

      {detail && (
        <ConnectionDetail
          provider={detail}
          connecting={connecting === detail.id || awaitingId === detail.id}
          onConnect={(p, enableMail) => void connect(p, enableMail)}
          onDisableMail={async (p) => {
            try { await connectionsApi.connectionsMailEnable(p.id, false); }
            catch { addToast({ message: 'No se pudo desactivar el correo', type: 'error' }); }
          }}
          onCancel={(p) => void cancel(p)}
          onDisconnect={(p) => void disconnect(p)}
          onSaveCreds={saveCreds}
          onClose={() => onDetailChange(null)}
        />
      )}
    </div>
  );
}
