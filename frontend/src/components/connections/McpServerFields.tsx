import { Check, Globe, Plus, Terminal, X } from 'lucide-react';
import Input from '../ui/Input';
import type { KeyValue, McpServerDraft } from './mcpServerPaste';

export const LABEL = 'mb-1.5 block text-sm font-medium text-[var(--text-secondary)]';
export const ICON_BUTTON =
  'rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]';
const BLANK_ROW: KeyValue = { key: '', value: '' };

export function KeyValueRows({
  rows,
  kind,
  onChange,
}: {
  rows: KeyValue[];
  kind: 'http' | 'stdio';
  onChange: (rows: KeyValue[]) => void;
}) {
  const noun = kind === 'http' ? 'encabezado' : 'variable';
  const shown = rows.length ? rows : [BLANK_ROW];
  const update = (index: number, patch: Partial<KeyValue>) =>
    onChange(shown.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const last = shown[shown.length - 1];
  return (
    <div>
      <span className={LABEL}>{kind === 'http' ? 'Encabezados HTTP' : 'Variables de entorno'}</span>
      <div className="space-y-2">
        {shown.map((row, index) => (
          <div key={index} className="flex items-center gap-2">
            <Input
              value={row.key}
              onChange={(e) => update(index, { key: e.target.value })}
              placeholder={kind === 'http' ? 'Clave' : 'NOMBRE'}
              aria-label={`Clave del ${noun} ${index + 1}`}
              spellCheck={false}
              className="min-w-0 flex-1 font-mono !text-sm"
            />
            <Input
              type="password"
              value={row.value}
              onChange={(e) => update(index, { value: e.target.value })}
              placeholder="Valor"
              aria-label={`Valor del ${noun} ${index + 1}`}
              spellCheck={false}
              className="min-w-0 flex-1 font-mono !text-sm"
            />
            {(shown.length > 1 || row.key || row.value) && (
              <button
                type="button"
                onClick={() => onChange(shown.filter((_, i) => i !== index))}
                aria-label={`Quitar ${noun} ${index + 1}`}
                className={ICON_BUTTON}
              >
                <X size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
      {(last.key || last.value) && (
        <button
          type="button"
          onClick={() => onChange([...shown, BLANK_ROW])}
          className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
        >
          <Plus size={12} />
          Añadir otro
        </button>
      )}
    </div>
  );
}

export function Detected({ draft }: { draft: McpServerDraft }) {
  const Icon = draft.transport === 'http' ? Globe : Terminal;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--text-secondary)]">
      <Check size={12} className="shrink-0 text-[var(--accent-green)]" aria-hidden />
      <Icon size={12} className="shrink-0" aria-hidden />
      <span className="shrink-0">{draft.transport === 'http' ? 'Servidor remoto' : 'Proceso local'}</span>
      <span className="truncate text-[var(--text-muted)]">· {draft.name}</span>
    </span>
  );
}
