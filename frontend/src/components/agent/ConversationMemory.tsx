import { Brain, ChevronDown, VenetianMask } from 'lucide-react';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { AgentProfile, AgentSession, ChatMemoryMode } from '../../api/agentApi';

export type MemoryChoice = ChatMemoryMode | 'incognito';
type Scope = [id: MemoryChoice, label: string, description: string];
const own = ['Perfil actual', 'Usa solo los recuerdos de este perfil.'] as const;

export default function ConversationMemory({
  session,
  profile,
  disabled,
  change,
  compact,
  menu,
}: {
  session: AgentSession | null;
  profile?: AgentProfile | null;
  disabled: boolean;
  compact: boolean;
  menu: ReactNode;
  change: (choice: MemoryChoice) => void;
}) {
  const restoreFocus = useRef<HTMLSelectElement | null>(null);
  useLayoutEffect(() => {
    if (disabled) return;
    const select = restoreFocus.current;
    restoreFocus.current = null;
    if (select && (document.activeElement === document.body || select.contains(document.activeElement))) {
      select.focus({ preventScroll: true });
    }
  }, [disabled]);
  if (!session) return null;
  const hasProfile = Boolean(session.profile);
  const limit = profile?.memory_scope;
  const none = limit === 'none' || Boolean('delegation' in session && session.delegation);
  const value = session.incognito ? 'incognito' : none ? 'none' : (session.memory_mode ?? 'default');
  const options: Scope[] = [];
  if (!none) {
    if (limit === 'own') options.push(['default', ...own]);
    else if (hasProfile) {
      options.push(
        ['default', 'Perfil y general compartida', 'Consulta ambas y guarda en el perfil.'],
        ['own', ...own],
      );
    } else options.push(['default', 'General compartida', 'Usa y actualiza la memoria general.']);
    options.push(['read-only', 'Solo lectura', 'Consulta recuerdos sin guardar nuevos.']);
  }
  options.push(
    ['none', 'Ninguna', 'No consulta ni guarda recuerdos.'],
    ['incognito', 'Incógnito', 'Sin memoria ni borradores en disco.'],
  );
  const selected = value === 'own' && limit === 'own' ? 'default' : value;
  const Icon = selected === 'incognito' ? VenetianMask : Brain;
  const [, label, description] = options.find(([id]) => id === selected) ?? [];
  const selector = (
    <label
      className={`agent-memory-scope relative flex max-w-full items-center rounded-lg text-[var(--text-primary)] ${
        compact ? 'mb-1 w-fit gap-1.5 px-2 py-1 text-xs' : 'min-w-0 flex-1 gap-2 px-2.5 py-1.5 text-sm'
      }`}
    >
      {compact && <Icon size={14} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />}
      <span
        aria-hidden="true"
        className={`flex min-w-0 flex-1 leading-snug ${compact ? 'gap-1.5' : 'flex-col gap-0.5'}`}
      >
        <span className="text-xs text-[var(--text-secondary)]">Memoria</span>
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          {!compact && selected === 'incognito' && <VenetianMask size={15} aria-hidden="true" />}
          <span className="truncate">{label}</span>
        </span>
      </span>
      <ChevronDown size={15} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
      <select
        aria-label="Alcance de memoria"
        aria-description={description}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none rounded-lg border-0 bg-transparent text-transparent disabled:cursor-default"
        disabled={disabled}
        value={selected}
        onPointerDown={(event) => {
          event.currentTarget.dataset.pointer = '';
        }}
        onKeyDown={(event) => {
          delete event.currentTarget.dataset.pointer;
          if (event.key === 'Escape' && event.target instanceof HTMLOptionElement) event.stopPropagation();
        }}
        onChange={(event) => {
          const option = options.find(([id]) => id === event.target.value);
          if (!option) return;
          if (event.currentTarget.contains(document.activeElement)) restoreFocus.current = event.currentTarget;
          change(option[0]);
        }}
      >
        {options.map(([id, label, description]) => (
          <option className="text-[var(--text-primary)]" key={id} value={id} aria-description={description}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
  if (compact) return selector;
  return (
    <div className="agent-memory-row flex shrink-0 items-center rounded-xl border border-[var(--border-subtle)] p-0.5">
      {menu}
      <span aria-hidden="true" className="mx-0.5 h-6 w-px shrink-0 bg-[var(--border-subtle)]" />
      {selector}
    </div>
  );
}
