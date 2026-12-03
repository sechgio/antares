import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Terminal, Trash2, Wrench } from 'lucide-react';
import { mcpApi, type McpServer } from '../../api/mcpApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import { useDialog } from '../../hooks/useDialog';
import Button from '../ui/Button';
import McpServerDialog from './McpServerDialog';
import McpToolPermissions from './McpToolPermissions';

function ServerCard({ server, onDeleted }: { server: McpServer; onDeleted: () => void }) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [expanded, setExpanded] = useState(false);
  const [connectionError, setConnectionError] = useState(false);
  const endpoint = server.transport === 'http' ? server.url : `${server.command} ${server.args.join(' ')}`;
  const onLoadError = useCallback(() => {
    setConnectionError(true);
    setExpanded(false);
  }, []);

  const toggleTools = () => {
    setConnectionError(false);
    setExpanded((value) => !value);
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

  return (
    <section className="rounded-xl border border-[var(--border-subtle)] p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-input)] text-[var(--text-secondary)]">
            <Terminal size={14} />
          </span>
          <div className="min-w-0">
            <div className="truncate text-base font-medium text-[var(--text-primary)]">{server.name}</div>
            <div className="truncate font-mono text-xs text-[var(--text-muted)]" title={endpoint}>
              {endpoint}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="rounded bg-[var(--bg-input)] px-1.5 py-0.5 text-2xs uppercase text-[var(--text-secondary)]">
            {server.transport}
          </span>
          {server.oauth && (
            <span className="rounded-sm bg-[var(--bg-input)] px-1.5 py-0.5 text-2xs uppercase text-[var(--text-secondary)] font-semibold tracking-eyebrow" title={`OAuth client_credentials · ${server.oauth.client_id}`}>
              OAuth
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={() => void remove()} aria-label={`Eliminar ${server.name}`}>
            <Trash2 size={14} />
          </Button>
        </div>
      </div>

      <div className="mt-2 flex items-center gap-3 pl-11 text-xs text-[var(--text-secondary)]">
        <button
          type="button"
          onClick={toggleTools}
          className="flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Wrench size={12} />
          {server.tools_count != null ? `${server.tools_count} herramientas` : 'Ver herramientas'}
        </button>
        {server.secret_keys.length > 0 && <span>Claves: {server.secret_keys.join(', ')}</span>}
      </div>
      {connectionError && <p className="mt-1.5 pl-11 text-xs text-[var(--accent-yellow)]" role="status">No se pudo conectar; vuelve a verificar</p>}

      {expanded && (
        <div className="mt-2 pl-11">
          <McpToolPermissions serverId={server.id} onLoadError={onLoadError} />
        </div>
      )}
      {server.transport === 'stdio' && <p className="mt-1.5 pl-11 text-xs text-[var(--text-muted)]">
        Este proceso se ejecuta con tu usuario de Windows. Puede acceder al sistema; los permisos de archivos de Antares no lo aíslan.
      </p>}
    </section>
  );
}

// Mientras carga reserva el alto de una tarjeta; vacía solo lo dice cuando ya respondió el backend.
function ServerList({ servers, showEmpty, onDeleted }: { servers: McpServer[] | null; showEmpty: boolean; onDeleted: () => void }) {
  if (servers === null) {
    return (
      <div aria-label="Cargando servidores MCP" className="h-20 animate-pulse rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] opacity-50" />
    );
  }
  if (!servers.length) {
    return showEmpty ? (
      <p className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-5 text-center text-sm text-[var(--text-muted)]">Ningún servidor MCP registrado todavía.</p>
    ) : null;
  }
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      {servers.map((s) => (
        <ServerCard key={s.id} server={s} onDeleted={onDeleted} />
      ))}
    </div>
  );
}

export default function McpServersView({ refreshKey = 0, onAdd }: {
  /** Cambia cuando otro punto de Complementos registra un servidor. */
  refreshKey?: number;
  /** Abre el diálogo compartido; sin él, la sección abre el suyo. */
  onAdd?: () => void;
}) {
  const { addToast } = useToast();
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [adding, setAdding] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await mcpApi.mcpServersList();
      setServers(res.servers.filter((server) => !server.provider));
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
