import { useCallback, useEffect, useState } from 'react';
import { Globe, Plus, Terminal, Trash2 } from 'lucide-react';
import { mcpApi, type McpServer } from '../../api/mcpApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import { useDialog } from '../../hooks/useDialog';
import Button from '../ui/Button';
import { hasProviderGlyph, ProviderIcon } from './connectionIcons';
import McpServerDialog from './McpServerDialog';
import McpToolPermissions from './McpToolPermissions';
import { countLabel } from '../../utils/format';
import { CATALOG_PILL, PILL_QUIET, PILL_SOLID } from '../complementos/catalogParts';

type Verification = { status: 'connecting' | 'degraded' } | { status: 'healthy'; toolsCount: number };

function ServerCard({ server, onDeleted }: { server: McpServer; onDeleted: () => void }) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [expanded, setExpanded] = useState(false);
  const [verification, setVerification] = useState<Verification | null>(null);
  const onLoad = useCallback((toolsCount: number) => setVerification({ status: 'healthy', toolsCount }), []);
  const onLoadError = useCallback(() => {
    setVerification({ status: 'degraded' });
    setExpanded(false);
  }, []);

  const toggleTools = () => {
    if (!expanded) setVerification({ status: 'connecting' });
    setExpanded(!expanded);
  };

  const remove = async () => {
    const ok = await confirm({
      title: 'Eliminar servidor',
      description: `¿Eliminar «${server.name}»? Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
      type: 'destructive',
    });
    if (!ok) return;
    try {
      await mcpApi.mcpServerDelete(server.id);
      addToast({ message: `Servidor ${server.name} eliminado`, type: 'success' });
      onDeleted();
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo eliminar el servidor'), type: 'error' });
    }
  };

  const status = verification?.status ?? server.health;
  const connecting = verification?.status === 'connecting';
  const connected = status === 'healthy';
  const action = connecting ? 'Conectando…' : connected ? 'Gestionar' : status === 'degraded' ? 'Reconectar' : 'Conectar';
  const toolsCount = verification?.status === 'healthy' ? verification.toolsCount : server.tools_count;

  return (
    <section className="group rounded-xl p-2.5 transition-colors duration-150 hover:bg-[var(--bg-elevated)] focus-within:bg-[var(--bg-elevated)]">
      <div className="flex items-center gap-3">
        <ServerIcon server={server} />
        <ServerIdentity server={server} connected={connected} toolsCount={toolsCount} />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void remove()}
          aria-label={`Eliminar ${server.name}`}
          className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100 group-focus-within:opacity-100"
        >
          <Trash2 size={14} />
        </Button>
        <Button
          size="none"
          variant="none"
          onClick={toggleTools}
          disabled={connecting}
          aria-label={`${action} ${server.name}`}
          aria-expanded={expanded}
          className={`${CATALOG_PILL} ${connected ? PILL_QUIET : PILL_SOLID}`}
        >
          {action}
        </Button>
      </div>
      {status === 'degraded' && <p className="mt-1.5 pl-[52px] text-xs text-[var(--accent-yellow)]" role="status">No se pudo conectar</p>}

      {expanded && (
        <div className="animate-fade-in mt-2 pl-[52px]">
          <McpToolPermissions serverId={server.id} onLoad={onLoad} onLoadError={onLoadError} />
        </div>
      )}
      {server.transport === 'stdio' && <p className="mt-1.5 pl-[52px] text-xs text-[var(--text-muted)]">
        Este proceso se ejecuta con tu usuario de Windows. Puede acceder al sistema; los permisos de archivos de Antares no lo aíslan.
      </p>}
    </section>
  );
}

function ServerIdentity({ server, connected, toolsCount }: { server: McpServer; connected: boolean; toolsCount: number | null }) {
  const isHttp = server.transport === 'http';
  const endpoint = isHttp ? server.url : `${server.command} ${server.args.join(' ')}`;
  const TransportIcon = isHttp ? Globe : Terminal;
  return (
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-base font-medium text-[var(--text-primary)]">{server.name}</span>
        <TransportIcon size={12} className="shrink-0 text-[var(--text-muted)]" aria-label={isHttp ? 'HTTP' : 'stdio'} />
        {server.oauth && (
          <span className="shrink-0 rounded-sm bg-[var(--bg-input)] px-1 py-px text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-secondary)]" title={`OAuth client_credentials · ${server.oauth.client_id}`}>
            OAuth
          </span>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--text-muted)]">
        {connected && <span className="size-1.5 shrink-0 rounded-full bg-[var(--accent-green)]" role="img" aria-label="Conectado" />}
        <span className="truncate font-mono" title={endpoint}>{hostOf(server) || endpoint}</span>
        {connected && toolsCount != null && (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0">{countLabel(toolsCount, 'herramienta', 'herramientas')}</span>
          </>
        )}
        {server.secret_keys.length > 0 && (
          <>
            <span aria-hidden>·</span>
            <span className="truncate">Claves: {server.secret_keys.join(', ')}</span>
          </>
        )}
      </div>
    </div>
  );
}

function hostOf(server: McpServer): string {
  if (server.transport !== 'http') return '';
  try {
    return new URL(server.url).host;
  } catch {
    return '';
  }
}

function brandOf(server: McpServer): string | null {
  const words = [...hostOf(server).toLowerCase().split('.'), ...server.name.toLowerCase().split(/[^a-z0-9]+/)];
  return words.find((word) => !(word in Object.prototype) && hasProviderGlyph(word)) ?? null;
}

const GRAPHEMES = new Intl.Segmenter('es', { granularity: 'grapheme' });

function firstGrapheme(text: string) {
  return GRAPHEMES.segment(text.trim())[Symbol.iterator]().next().value?.segment ?? '';
}

function ServerIcon({ server }: { server: McpServer }) {
  const brand = brandOf(server);
  if (brand) return <ProviderIcon providerId={brand} label={server.name} size={40} />;
  return (
    <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-secondary)]">
      {server.transport === 'stdio' ? <Terminal size={16} /> : <span className="text-base font-semibold uppercase">{firstGrapheme(server.name) || '?'}</span>}
    </span>
  );
}

const SERVER_GRID = '-mx-2.5 grid grid-cols-1 gap-x-3 gap-y-1 lg:grid-cols-2';
let lastServerCount = 1;

function ServerList({ servers, showEmpty, onDeleted }: { servers: McpServer[] | null; showEmpty: boolean; onDeleted: () => void }) {
  if (servers === null) {
    return (
      <div aria-label="Cargando servidores MCP" aria-busy="true" className={`loading-reveal ${SERVER_GRID}`}>
        {Array.from({ length: lastServerCount }, (_, i) => (
          <div key={i} className="flex animate-pulse items-center gap-3 p-2.5" aria-hidden="true">
            <div className="size-10 shrink-0 rounded-xl bg-[var(--bg-input)]" />
            <div className="min-w-0 flex-1">
              <div className="h-[1lh] w-2/3 rounded bg-[var(--bg-input)] text-base" />
              <div className="h-[1lh] rounded bg-[var(--bg-input)] text-xs" />
            </div>
            <div className="h-[26px] w-[38px] shrink-0 rounded bg-[var(--bg-input)]" />
            <div className={`${CATALOG_PILL} bg-[var(--bg-input)]`} />
          </div>
        ))}
      </div>
    );
  }
  if (!servers.length) {
    return showEmpty ? (
      <p className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-5 text-center text-sm text-[var(--text-muted)]">Ningún servidor MCP registrado todavía.</p>
    ) : null;
  }
  return (
    <div className={SERVER_GRID}>
      {servers.map((s) => (
        <ServerCard key={s.id} server={s} onDeleted={onDeleted} />
      ))}
    </div>
  );
}

export default function McpServersView({ refreshKey = 0, onAdd }: {
  refreshKey?: number;
  onAdd?: () => void;
}) {
  const { addToast } = useToast();
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [adding, setAdding] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await mcpApi.mcpServersList();
      const custom = res.servers.filter((server) => !server.provider);
      lastServerCount = custom.length;
      setServers(custom);
    } catch (err) {
      setServers((current) => current ?? []);
      addToast({ message: errorMessage(err, 'No se pudieron cargar los servidores MCP'), type: 'error' });
    }
  }, [addToast]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">Servidores MCP</h2>
          <p className="mt-0.5 text-sm text-[var(--text-muted)]">Herramientas propias o de terceros por protocolo MCP.</p>
        </div>
        <Button size="sm" variant="ghost" className="shrink-0 whitespace-nowrap" onClick={() => (onAdd ? onAdd() : setAdding(true))}>
          <Plus size={13} className="mr-1" />
          Añadir servidor
        </Button>
      </div>

      <ServerList servers={servers} showEmpty onDeleted={() => void refresh()} />
      {adding && <McpServerDialog onClose={() => setAdding(false)} onAdded={() => void refresh()} />}
    </div>
  );
}
