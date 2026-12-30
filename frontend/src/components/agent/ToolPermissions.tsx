import { useEffect, useId, useState } from 'react';
import { agentApi, type AgentToolRule, type AgentToolSpec, type ToolPermissionLevel } from '../../api/agentApi';
import catalog from '../../../../shared/agent-channels.json';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';

const levels = {
  always_allow: 'Permitir siempre',
  auto_review: 'Auto-revisión',
  needs_approval: 'Pedir aprobación',
  blocked: 'Bloqueada',
} satisfies Record<ToolPermissionLevel, string>;
const selectClass =
  'max-w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-2 py-2 text-sm';

type Tool = AgentToolSpec & { permission: NonNullable<AgentToolSpec['permission']> };
export type ToolPermissionProps = {
  sessionId: string;
  rules: AgentToolRule[];
  onSave: (rules: AgentToolRule[]) => Promise<boolean>;
};

function LevelPicker({
  label,
  rule,
  manual,
  change,
}: {
  label: string;
  rule?: AgentToolRule;
  manual: boolean;
  change: (value: string) => void;
}) {
  return (
    <select
      aria-label={label}
      className={selectClass}
      value={rule?.level ?? ''}
      onChange={(event) => change(event.target.value)}
    >
      <option value="">{rule ? 'Restablecer' : 'Heredar'}</option>
      {Object.entries(levels).map(([value, text]) => (
        <option key={value} value={value} disabled={manual && ['always_allow', 'auto_review'].includes(value)}>
          {text}
        </option>
      ))}
    </select>
  );
}

function effective(tool: Tool, own?: AgentToolRule, group?: AgentToolRule) {
  const { base, rule, channel, manual } = tool.permission;
  const global = tool.permission.globalRule;
  if (global && (global === 'deny' || (own ?? group)?.level !== 'blocked'))
    return (rule === 'deny' ? levels.blocked : levels.needs_approval) +
      (rule === global ? ' · Regla global · ' : ' · Canal del chat · ') + catalog.channels[channel].label;
  const source = own ? 'Herramienta' : group ? 'Módulo' : rule ? 'Canal ' + catalog.channels[channel].label : 'Modo';
  const requested = own?.level ?? group?.level ?? base;
  const level = manual && requested !== 'blocked' ? 'needs_approval' : requested;
  return levels[level] + ' · ' + source + (manual && level !== 'blocked' ? ' · Aprobación obligatoria' : '');
}

export default function ToolPermissions({
  sessionId,
  rules,
  disabled,
  onClose,
  onSave,
}: ToolPermissionProps & {
  disabled: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(rules);
  const [tools, setTools] = useState<Tool[]>();
  const [group, setGroup] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    let active = true;
    void agentApi.agentToolsList(sessionId).then(
      ({ tools }) => {
        if (active) setTools(tools.filter((tool): tool is Tool => !!tool.permission));
      },
      () => {
        if (active) setTools([]);
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId]);

  const groups = [...new Set(tools?.map((tool) => tool.permission.group))].sort();
  const selected = group || groups[0];
  const members = tools?.filter((tool) => tool.permission.group === selected) ?? [];
  const moduleRule = draft.find((item) => item.scope === 'module' && item.target === selected);
  const matches = members.filter((tool) => tool.name.toLowerCase().includes(query.trim().toLowerCase()));
  function change(scope: AgentToolRule['scope'], target: string, value: string) {
    const next = draft.filter((rule) => rule.scope !== scope || rule.target !== target);
    if (value) next.push({ scope, target, level: value as ToolPermissionLevel });
    setDraft(next);
  }
  return (
    <DialogSurface labelledBy={id} onClose={onClose} portal className="max-w-[44rem] p-5">
      <h2 id={id} className="text-lg font-semibold">
        Permisos por herramienta
      </h2>
      <p className="mt-1 mb-4 text-sm text-[var(--text-secondary)]">
        La auto-revisión solo permite lecturas y acciones de bajo riesgo con acceso autorizado.
        En «Acceso completo», las acciones que necesitan aprobación se bloquean sin preguntar.
      </p>
      {!tools ? (
        <p role="status">Cargando herramientas…</p>
      ) : !tools.length ? (
        <p role="alert">No se pudieron cargar los permisos.</p>
      ) : (
        <fieldset disabled={disabled} className="min-w-0 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 text-sm">
              Módulo o conector
              <select
                className={selectClass}
                value={selected}
                onChange={(event) => {
                  setGroup(event.target.value);
                  setQuery('');
                }}
              >
                {groups.map((name) => (
                  <option key={name} value={name}>
                    {name.replace('connections:', '')}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid gap-1 text-sm">
              Permiso del módulo
              <LevelPicker
                label="Permiso del módulo"
                rule={moduleRule}
                manual={members.every((t) => t.permission.manual)}
                change={(value) => change('module', selected, value)}
              />
            </div>
          </div>
          <input
            className={selectClass + ' w-full'}
            type="search"
            value={query}
            aria-label="Buscar en el módulo"
            placeholder="Buscar en el módulo"
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="custom-scrollbar max-h-[42vh] overflow-y-auto">
            {!matches.length && <p role="status">Sin coincidencias</p>}
            {matches.map((tool) => {
              const own = draft.find((rule) => rule.scope === 'tool' && rule.target === tool.name);
              return (
                <div
                  key={tool.name}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] py-3 pr-2"
                >
                  <div className="min-w-0 text-sm">
                    <div className="break-all font-medium">{tool.name}</div>
                    <div className="text-xs text-[var(--text-secondary)]">{effective(tool, own, moduleRule)}</div>
                  </div>
                  <LevelPicker
                    label={tool.name}
                    rule={own}
                    manual={tool.permission.manual}
                    change={(value) => change('tool', tool.name, value)}
                  />
                </div>
              );
            })}
          </div>
        </fieldset>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button
          size="sm"
          disabled={disabled || !tools?.length || draft === rules}
          onClick={async () => {
            if (await onSave(draft)) onClose();
          }}
        >
          Guardar cambios
        </Button>
      </div>
    </DialogSurface>
  );
}
