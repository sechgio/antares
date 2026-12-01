import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Plus, Terminal } from 'lucide-react';
import { onNotify } from '../../api';
import { agentApi, type AgentProfile, type AgentToolSpec } from '../../api/agentApi';
import { connectionsApi, type ConnectionProviderSpec } from '../../api/connectionsApi';
import { mcpApi, type McpServer } from '../../api/mcpApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Toggle from '../ui/Toggle';
import { ProviderIcon } from '../connections/connectionIcons';

const PROVIDER_TOOL_PREFIXES: Record<string, string[]> = {
  google: ['gdrive_', 'gsheets_', 'gmail_'],
  microsoft: ['onedrive_', 'excel_', 'outlook_'],
  github: ['github_'],
  slack: ['slack_'],
};
const EMPTY_LOGOS = ['google', 'microsoft', 'github', 'slack'];

type Connector = {
  key: string;
  name: string;
  detail: string;
  icon: ReactNode;
  tools: string[];
  fix: string | null;
  openId: string;
};

const needsOwner = (p: ConnectionProviderSpec) => p.state === 'missing_scopes' || p.state === 'reauth_required';

export function botAllows(profile: Pick<AgentProfile, 'tools' | 'tools_deny'>, tool: string) {
  return profile.tools === null ? !profile.tools_deny?.includes(tool) : profile.tools.includes(tool);
}

export function withConnectorAccess(profile: Pick<AgentProfile, 'tools' | 'tools_deny'>, tools: string[], on: boolean) {
  if (profile.tools === null) {
    const deny = new Set(profile.tools_deny ?? []);
    for (const tool of tools)
      if (on) deny.delete(tool);
      else deny.add(tool);
    return { tools: null, tools_deny: [...deny] };
  }
  const allow = new Set(profile.tools);
  for (const tool of tools)
    if (on) allow.add(tool);
    else allow.delete(tool);
  return { tools: [...allow], tools_deny: [] };
}

export function botConnectors(
  providers: ConnectionProviderSpec[],
  servers: McpServer[],
  tools: AgentToolSpec[],
): Connector[] {
  const names = tools.map((tool) => tool.name);
  const matching = (prefixes: string[]) => names.filter((name) => prefixes.some((prefix) => name.startsWith(prefix)));
  return [
    ...providers
      .filter((p) => p.connected || needsOwner(p))
      .map((p) => ({
        key: `provider:${p.id}`,
        name: p.label,
        detail: p.account || p.description,
        icon: <ProviderIcon providerId={p.id} label={p.label} size={28} />,
        tools: matching(PROVIDER_TOOL_PREFIXES[p.id] ?? []),
        fix: p.connected ? null : 'Reconectar',
        openId: p.id,
      })),
    ...servers.map((server) => ({
      key: `mcp:${server.id}`,
      name: server.name,
      detail: server.tools_count != null ? `${server.tools_count} herramientas MCP` : 'Servidor MCP',
      icon: (
        <span className="flex size-7 items-center justify-center rounded-md bg-[var(--bg-input)] text-[var(--text-secondary)]">
          <Terminal size={14} aria-hidden="true" />
        </span>
      ),
      tools: matching([`mcp__${server.id}__`]),
      fix: null,
      openId: '',
    })),
  ];
}

export default function AgentBotConnectors({
  profile,
  onOpenComplementos,
  onProfileSaved,
}: {
  profile: AgentProfile;
  onOpenComplementos: (id?: string) => void;
  onProfileSaved: (profile: AgentProfile) => void;
}) {
  const { addToast } = useToast();
  const [connectors, setConnectors] = useState<Connector[] | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [providers, servers, tools] = await Promise.all([
      connectionsApi
        .connectionsProviders()
        .then((res) => res.providers)
        .catch(() => []),
      mcpApi
        .mcpServersList()
        .then((res) => res.servers)
        .catch(() => []),
      agentApi
        .agentToolsList()
        .then((res) => res.tools)
        .catch(() => []),
    ]);
    setConnectors(botConnectors(providers, servers, tools));
  }, []);

  useEffect(() => {
    void load();
    return onNotify((method) => {
      if (method === 'connections.changed') void load();
    });
  }, [load]);

  const setAccess = async (connector: Connector, on: boolean) => {
    setSaving(connector.key);
    try {
      const res = await agentApi.agentProfileSave({
        id: profile.id,
        name: profile.name,
        description: profile.description,
        instructions: profile.instructions,
        starter: profile.starter,
        ...withConnectorAccess(profile, connector.tools, on),
      });
      onProfileSaved(res.profile);
    } catch (err) {
      addToast({ message: errorMessage(err, `No se pudo cambiar el acceso a ${connector.name}`), type: 'error' });
    } finally {
      setSaving(null);
    }
  };

  if (connectors === null)
    return (
      <p role="status" className="px-2 py-1 text-[12px] text-[var(--text-muted)]">
        Cargando…
      </p>
    );

  if (connectors.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
        <div className="flex gap-2" aria-hidden="true">
          {EMPTY_LOGOS.map((id) => (
            <ProviderIcon key={id} providerId={id} label={id} size={28} />
          ))}
        </div>
        <p className="max-w-56 text-[12px] leading-[18px] text-[var(--text-muted)]">
          Da a {profile.name} acceso a tu correo, archivos y otras apps.
        </p>
        <button
          type="button"
          onClick={() => onOpenComplementos()}
          className="flex h-7 items-center gap-1 rounded-md bg-[var(--text-primary)] px-2.5 text-[12px] font-medium text-[var(--bg-base)] transition-opacity hover:opacity-90"
        >
          <Plus size={13} aria-hidden="true" />
          Añadir un conector
        </button>
      </div>
    );
  }

  return (
    <section aria-label="Conectores" className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 pb-1 pl-2.5 pr-1">
        <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">Conectores</h3>
        <button
          type="button"
          onClick={() => onOpenComplementos()}
          className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
        >
          <Plus size={13} aria-hidden="true" />
          Añadir
        </button>
      </div>
      <ul className="flex flex-col rounded-[10px] border border-[var(--border-subtle)] p-1">
        {connectors.map((connector) => {
          const allowed = connector.tools.some((tool) => botAllows(profile, tool));
          return (
            <li
              key={connector.key}
              className="flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-[var(--bg-input)]"
            >
              {connector.icon}
              <button
                type="button"
                onClick={() => onOpenComplementos(connector.openId || undefined)}
                className="min-w-0 flex-1 text-left"
              >
                <span className="block truncate text-[13px] font-medium leading-5 text-[var(--text-primary)]">
                  {connector.name}
                </span>
                <span className="block truncate text-[11px] leading-4 text-[var(--text-muted)]">
                  {connector.detail}
                </span>
              </button>
              {connector.fix ? (
                <button
                  type="button"
                  onClick={() => onOpenComplementos(connector.openId)}
                  className="h-6 shrink-0 rounded-md border border-[var(--border-subtle)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
                >
                  {connector.fix}
                </button>
              ) : connector.tools.length > 0 ? (
                <Toggle
                  checked={allowed}
                  disabled={saving !== null}
                  aria-label={`Permitir a ${profile.name} usar ${connector.name}`}
                  onChange={(on) => void setAccess(connector, on)}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
