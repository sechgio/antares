import { useCallback, useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { agentApi, type AgentScopedRule } from '../../api/agentApi';
import { mcpApi, type McpTool } from '../../api/mcpApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import { SegmentedControl } from '../ui/SegmentedControl';

export type ToolPermission = 'allow' | 'ask' | 'block';

const OPTIONS: { value: ToolPermission; label: string }[] = [
  { value: 'allow', label: 'Permitir' },
  { value: 'ask', label: 'Preguntar' },
  { value: 'block', label: 'Bloquear' },
];

// «Permitir» es una regla con alcance mcp «servidor/herramienta» (Permisos del agente);
// «Bloquear» retira la herramienta del catálogo del agente; «Preguntar» es el comportamiento por defecto.
export function ruleValue(serverId: string, tool: string) {
  return `${serverId}/${tool}`.toLowerCase();
}

export function permissionOf(tool: McpTool, rules: AgentScopedRule[], serverId: string): ToolPermission {
  if (tool.enabled === false) return 'block';
  const value = ruleValue(serverId, tool.name);
  return rules.some((rule) => rule.scope === 'mcp' && rule.decision === 'allow' && rule.value.toLowerCase() === value)
    ? 'allow'
    : 'ask';
}

export function withPermission(rules: AgentScopedRule[], serverId: string, tool: string, next: ToolPermission) {
  const value = ruleValue(serverId, tool);
  const kept = rules.filter(
    (rule) => !(rule.scope === 'mcp' && rule.value.toLowerCase() === value && rule.decision === 'allow'),
  );
  return next === 'allow' ? [...kept, { scope: 'mcp' as const, value, decision: 'allow' as const }] : kept;
}

const ruleable = (name: string) => /^[^\s/]+$/.test(name);

const FILTER_FROM = 8;

export function matchesTool(tool: McpTool, query: string) {
  const q = query.trim().toLowerCase();
  return !q || tool.name.toLowerCase().includes(q) || (tool.description ?? '').toLowerCase().includes(q);
}

export default function McpToolPermissions({ serverId, onLoad, onLoadError }: {
  serverId: string;
  onLoad?: (toolsCount: number) => void;
  onLoadError?: () => void;
}) {
  const { addToast } = useToast();
  const [tools, setTools] = useState<McpTool[] | null>(null);
  const [rules, setRules] = useState<AgentScopedRule[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    try {
      const [res, policy] = await Promise.all([
        mcpApi.mcpServerTools(serverId),
        agentApi.agentPolicyGet().catch(() => ({ scoped_rules: [] as AgentScopedRule[] })),
      ]);
      setTools(res.tools);
      setRules(policy.scoped_rules ?? []);
      onLoad?.(res.tools.length);
    } catch (err) {
      setTools(null);
      onLoadError?.();
      addToast({ message: errorMessage(err, 'No se pudieron listar las herramientas'), type: 'error' });
    }
  }, [serverId, addToast, onLoad, onLoadError]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (tool: McpTool, next: ToolPermission) => {
    if (saving) return;
    const before = { tools, rules };
    setSaving(tool.name);
    setTools(
      (items) =>
        items?.map((item) => (item.name === tool.name ? { ...item, enabled: next !== 'block' } : item)) ?? null,
    );
    try {
      if ((tool.enabled !== false) !== (next !== 'block')) {
        await mcpApi.mcpServerToolSet(serverId, tool.name, next !== 'block');
      }
      const nextRules = withPermission(rules, serverId, tool.name, next);
      if (nextRules.length !== rules.length) {
        const saved = await agentApi.agentPolicyScopedRulesSet(nextRules);
        setRules(saved.scoped_rules);
      }
    } catch (err) {
      setTools(before.tools);
      setRules(before.rules);
      addToast({ message: errorMessage(err, 'No se pudo guardar el permiso de la herramienta'), type: 'error' });
    } finally {
      setSaving(null);
    }
  };

  if (tools === null) return <p className="py-2 text-xs text-[var(--text-muted)]">Cargando herramientas…</p>;
  if (!tools.length) return <p className="py-2 text-xs text-[var(--text-muted)]">Sin herramientas publicadas</p>;

  const active = tools.filter((tool) => tool.enabled !== false).length;
  const visible = tools.filter((tool) => matchesTool(tool, query));
  return (
    <div>
      <div className="mb-1 flex items-center gap-3">
        <p className="shrink-0 text-xs tabular-nums text-[var(--text-muted)]">
          {active} de {tools.length} activas
        </p>
        {tools.length > FILTER_FROM && (
          <label className="ml-auto flex h-7 min-w-0 max-w-[220px] flex-1 items-center gap-1.5 rounded-md bg-[var(--bg-input)] px-2 text-[var(--text-muted)] focus-within:ring-1 focus-within:ring-[var(--accent-primary)]">
            <Search size={12} aria-hidden="true" className="shrink-0" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filtrar herramientas"
              aria-label="Filtrar herramientas"
              className="min-w-0 flex-1 bg-transparent text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
            />
          </label>
        )}
      </div>
      {!visible.length && <p className="py-3 text-xs text-[var(--text-muted)]">Ninguna herramienta coincide con «{query.trim()}»</p>}
      <ul aria-label="Permisos de herramientas" className="divide-y divide-[var(--border-subtle)]">
        {visible.map((tool) => {
          const permission = permissionOf(tool, rules, serverId);
          const blocked = permission === 'block';
          return (
            <li key={tool.name} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
              <div className="min-w-[160px] flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <code
                    className={`truncate text-xs font-medium transition-colors duration-150 ${
                      blocked ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]'
                    }`}
                    title={tool.name}
                  >
                    {tool.name}
                  </code>
                  <span
                    className={`shrink-0 rounded-sm px-1 text-2xs font-medium ${
                      tool.read_only
                        ? 'bg-[var(--bg-input)] text-[var(--text-muted)]'
                        : 'bg-[color:color-mix(in_srgb,var(--accent-yellow)_14%,transparent)] text-[var(--accent-yellow)]'
                    }`}
                  >
                    {tool.read_only ? 'Lectura' : 'Escritura'}
                  </span>
                </div>
                {tool.description && (
                  <p className="mt-0.5 line-clamp-1 text-xs text-[var(--text-muted)]" title={tool.description}>
                    {tool.description}
                  </p>
                )}
              </div>
              <SegmentedControl<ToolPermission>
                aria-label={`Permiso de ${tool.name}`}
                value={permission}
                disabled={saving !== null}
                onChange={(next) => {
                  if (next !== permission) void change(tool, next);
                }}
                options={ruleable(tool.name) ? OPTIONS : OPTIONS.filter((option) => option.value !== 'allow')}
                className="ml-auto flex w-[216px] shrink-0 gap-0.5 rounded-lg bg-[var(--bg-input)] p-0.5"
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
