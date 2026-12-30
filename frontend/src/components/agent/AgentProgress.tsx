import { X } from 'lucide-react';
import { ConversationLanguage, conversationLanguage, currentStep, progressText } from './statusPhrase';
import { ElapsedTime } from './ActivityLabel';
import type { AgentMessage } from '../../api/agentApi';
import { useContext, useLayoutEffect, useRef } from 'react';
import Button from '../ui/Button';
import { statusLabel } from './agentStatus';
import CopyButton from './CopyButton';

export type AgentProgressItem = {
  key: string;
  source: 'subagent' | 'shell_job';
  id: string;
  name: string;
  event: 'start' | 'step' | 'finish' | 'error';
  status: string;
  detail: string;
  output: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  seq?: number;
  cancellable: boolean;
};

export const PROGRESS_LIMIT = 6;

export function isActiveProgress(item: AgentProgressItem): boolean {
  return item.event === 'start' || item.event === 'step';
}

function progressOutput(raw: Record<string, unknown>) {
  return {
    stdout: typeof raw.stdout === 'string' ? raw.stdout : undefined,
    stderr: typeof raw.stderr === 'string' ? raw.stderr : undefined,
    exitCode: typeof raw.exit_code === 'number' ? raw.exit_code : undefined,
  };
}

function sequence(raw: Record<string, unknown>) { return typeof raw.seq === 'number' ? { seq: raw.seq } : {}; }

export function parseAgentProgress(session: string, params: unknown): AgentProgressItem | null {
  if (!params || typeof params !== 'object') return null;
  const raw = params as Record<string, unknown>;
  if (raw.session_id !== session) return null;
  const source = raw.source === 'shell_job' ? 'shell_job' : raw.source === 'subagent' ? 'subagent' : null;
  const event = (['start', 'step', 'finish', 'error'] as const).find((phase) => phase === raw.event) ?? null;
  const id = typeof raw.id === 'string' ? raw.id : typeof raw.job_id === 'string' ? raw.job_id : '';
  if (!source || !event || !id) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '';
  const detail = [raw.detail, raw.tool, raw.task]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim() ?? '';
  const output = [raw.stdout, raw.stderr]
    .filter((value): value is string => typeof value === 'string' && value.length > 0).join('\n').trim();
  return {
    key: `${source}:${id}`,
    ...sequence(raw),
    source,
    id,
    name,
    event,
    status: typeof raw.status === 'string' ? raw.status : event,
    detail,
    output,
    ...progressOutput(raw),
    cancellable: raw.cancellable !== false && (event === 'start' || event === 'step'),
  };
}

export function mergeAgentProgress(current: AgentProgressItem[], next: AgentProgressItem): AgentProgressItem[] {
  const index = current.findIndex((item) => item.key === next.key);
  const previous = current[index];
  if (previous && ignoresProgress(previous, next)) return current;
  const merged = previous ? combineProgress(previous, next) : next;
  const items = previous ? current.map((item, at) => at === index ? merged : item) : [...current, merged];
  return retainProgress(items);
}

function ignoresProgress(previous: AgentProgressItem, next: AgentProgressItem) {
  if (previous.seq !== undefined && next.seq !== undefined && previous.seq >= next.seq) return true;
  return isActiveProgress(next) && (!isActiveProgress(previous) || previous.status === 'cancelling');
}

function combineProgress(previous: AgentProgressItem, next: AgentProgressItem) {
  return {
    ...previous,
    ...next,
    name: next.name || previous.name,
    detail: next.detail || previous.detail,
    output: next.output || previous.output,
    stdout: next.stdout ?? previous.stdout,
    stderr: next.stderr ?? previous.stderr,
    exitCode: next.exitCode ?? previous.exitCode,
  };
}

function retainProgress(items: AgentProgressItem[]) {
  if (items.length <= PROGRESS_LIMIT) return items;
  const active = items.filter(isActiveProgress);
  const allowance = PROGRESS_LIMIT - active.length;
  const terminal = allowance > 0
    ? items.filter((item) => !isActiveProgress(item)).slice(-allowance)
    : [];
  return items.filter((item) => active.includes(item) || terminal.includes(item));
}

export function progressName(item: AgentProgressItem): string {
  return item.name || (item.source === 'shell_job' ? 'Job' : 'Subagente');
}

export function progressLabel(item: AgentProgressItem): string {
  if (item.event === 'start') return item.detail ? `inicio · ${item.detail}` : 'inicio';
  if (item.event === 'step') return item.detail ? `paso · ${item.detail}` : 'paso';
  const phase = item.event === 'error' ? 'error' : 'fin';
  return `${phase} · ${statusLabel(item.status)}${item.detail ? ` · ${item.detail}` : ''}`;
}

function ProgressDetails({ item }: { item: AgentProgressItem }) {
  const name = progressName(item);
  const label = progressText(progressLabel(item), useContext(ConversationLanguage));
  return (
    <>
      <p className="truncate text-sm font-medium text-[var(--text-primary)]" title={name}>{name}</p>
      <p className="truncate text-xs text-[var(--text-muted)]" title={label}>{label}</p>
      {item.source === 'shell_job' ? <ShellOutput item={item} /> : item.output && (
        <pre className="mt-0.5 max-h-16 overflow-hidden whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed text-[var(--text-muted)]">{item.output.slice(-400)}</pre>
      )}
    </>
  );
}

function ShellOutput({ item }: { item: AgentProgressItem }) {
  const settled = !isActiveProgress(item);
  return <>
    {item.exitCode !== undefined && <p className="text-xs text-[var(--text-secondary)]">Código de salida {item.exitCode}</p>}
    {item.stdout && <ShellOutputStream label="Salida estándar" text={item.stdout} settled={settled} />}
    {item.stderr && <ShellOutputStream label="Salida de error" text={item.stderr} settled={settled} />}
  </>;
}

function ShellOutputStream({ label, text, settled }: { label: string; text: string; settled: boolean }) {
  const logRef = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const log = logRef.current;
    if (log && follow.current) log.scrollTop = log.scrollHeight;
  }, [text]);
  return <div className="group mt-1 rounded-md bg-[var(--bg-elevated)] p-2">
    <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
      <span>{label}</span>
      {settled && <CopyButton text={text} label={`Copiar ${label.toLowerCase()}`} />}
    </div>
    <pre ref={logRef} role="region" aria-label={label} tabIndex={0}
      onScroll={({ currentTarget: log }) => { follow.current = log.scrollHeight - log.scrollTop - log.clientHeight < 24; }}
      className="custom-scrollbar max-h-24 overflow-auto whitespace-pre-wrap break-words text-2xs leading-relaxed">{text}</pre>
  </div>;
}

function PlanProgress({ messages = [], running }: { messages?: AgentMessage[]; running?: boolean }) {
  if (!running) return null;
  const index = messages.map(message => message.role).lastIndexOf('user');
  const calls = messages.slice(index + 1).flatMap(message => message.tool_calls ?? []);
  const step = currentStep(calls, conversationLanguage(messages));
  return step && <div className="flex min-w-0 items-center gap-2 px-3 py-2 text-sm">
    <span className="truncate" title={step}>{step}</span><ElapsedTime since={messages[index]?.ts} />
  </div>;
}

export default function AgentProgress({ items, cancelling, onCancel, messages, running }: {
  messages?: AgentMessage[];
  running?: boolean;
  items: AgentProgressItem[];
  cancelling: string;
  onCancel: (item: AgentProgressItem) => void;
}) {
  const plan = <PlanProgress messages={messages} running={running} />;
  if (items.length === 0) return plan;
  const active = items.filter(isActiveProgress).length;
  return (
    <section aria-label="Progreso en vivo" className="agent-progress mb-2 overflow-hidden rounded-xl border border-[var(--border-subtle)]">
      {plan}
      <div className="flex items-center gap-2 px-3 py-2 text-sm text-[var(--text-secondary)]">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />
        <span className="font-medium">Progreso</span>
        <span className="text-xs text-[var(--text-muted)]">{active > 0 ? `${active} en curso` : 'sin actividad'}</span>
      </div>
      <ul className="custom-scrollbar max-h-40 overflow-y-auto px-1 pb-1">
        {items.map((item) => {
          return (
            <li key={item.key} className="agent-progress-item flex min-w-0 items-start gap-2 rounded-lg px-2 py-1.5">
              <span className="mt-0.5 shrink-0 rounded-sm bg-[var(--bg-elevated)] px-1.5 py-0.5 text-2xs font-medium text-[var(--text-muted)]">
                {item.source === 'shell_job' ? 'Job' : 'Subagente'}
              </span>
              {item.source === 'shell_job' ? (
                <details className="min-w-0 flex-1">
                  <summary className="cursor-pointer truncate text-sm font-medium text-[var(--text-primary)]">
                    Comando en segundo plano · {statusLabel(item.status)}
                  </summary>
                  <ProgressDetails item={item} />
                </details>
              ) : <div className="min-w-0 flex-1"><ProgressDetails item={item} /></div>}
              {item.cancellable && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0 text-xs"
                  aria-label={`Cancelar ${progressName(item)}`}
                  title="Cancelar"
                  disabled={cancelling === item.key}
                  onClick={() => onCancel(item)}
                >
                  <X size={12} aria-hidden="true" />
                  {cancelling === item.key ? 'Cancelando…' : 'Cancelar'}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
