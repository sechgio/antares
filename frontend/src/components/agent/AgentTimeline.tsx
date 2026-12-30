import approvalCopy from '../../../../shared/agent-approval-copy.json';
import { editedMessage, FileSelection, MessageFields } from './ApprovalFields';
import { Fragment, memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, FilePen, Loader2, Plug, ShieldCheck, Terminal, TriangleAlert } from 'lucide-react';
import type { agentApi, AgentApproval, AgentChannel, AgentMessage, AgentPanel, AgentQuestion, AgentToolCall, MailDraftPreview, AgentDecisionRule } from '../../api/agentApi';
import Button from '../ui/Button';
import Toggle from '../ui/Toggle';
import AgentAvatar from './AgentAvatar';
import BrokerReceipt from './BrokerReceipt';
import { DiffStats, FileDiff } from './FileDiff';
import { fileChange } from './diffLines';
import type { FileChange } from './diffLines';
import { FileCard } from './ContextChips';
import { FilePreviewContext } from './filePreviewContext';
import { MentionablesContext, MentionText, profileName } from './agentMentions';
import AgentFileCards from './AgentFileCards';
import { redactSecrets } from '../../../../shared/memory-secrets.js';
import AssistantAnswer from './AssistantAnswer';
import MessageActions from './MessageActions';
import { splitMessageReply } from './messageReply';
import PanelRenderer, { type PanelRespond } from './PanelRenderer';
import QuestionCard, { AnsweredQuestion, answeredQuestion } from './QuestionCard';
import Reasoning, { ThinkingStatus } from './Reasoning';
import { approvalPresentation } from './approvalPresentation';
import { mcpServer, methodLabel } from './methodLabels';
import { ConversationLanguage, progressText, activityText, joinActivityLabels, liveStatus, thinkingPhrase, turnStatus, workingPhrase } from './statusPhrase';
import ActivityLabel, { ElapsedTime } from './ActivityLabel';
import { TASK_BODY, TASK_ROW, TOOL_ICONS, ToolCallStep, skillName, toolIcon } from './ToolCallStep';
import { ToolCode, errorText, mailDraft, MailDraftContent } from './ToolOutput';

export { groupTurns, placeArtifacts, placePanels, type TimelineTurn } from './timelineTurns';
export type TranscriptView = 'normal' | 'thinking' | 'verbose';

interface AgentIdentity {
  seed: string;
  color?: string;
  mascot?: string;
  name: string;
  isBot?: boolean;
}

const DAY_FORMAT = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'long' });

export function dayLabel(ts: number, now = Date.now()): string {
  const day = new Date(ts);
  const today = new Date(now);
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start(today) - start(day)) / 86_400_000);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Ayer';
  return DAY_FORMAT.format(day);
}

export function TranscriptTimeSeparator({ label, ts }: { label: string; ts: number }) {
  return (
    <div className="agent-transcript-time flex justify-center py-1" role="separator" aria-label={label}>
      <time dateTime={new Date(ts).toISOString()} className="text-sm tabular-nums leading-normal text-[var(--text-muted)]">
        {label}
      </time>
    </div>
  );
}

function UserAttachments({ attachments }: { attachments: AgentMessage['attachments'] }) {
  const onPreview = useContext(FilePreviewContext);
  if (!attachments?.length) return null;
  return (
    <div aria-label="Archivos del mensaje" className="agent-user-attachments flex w-[320px] max-w-[88%] flex-col gap-1.5">
      {attachments.map((file, index) => <Button key={`${index}:${file.path}`} variant="none" size="none"
        disabled={file.folder || !onPreview} aria-label={`Previsualizar ${file.path.split(/[\\/]/).pop() || file.path}`}
        onClick={() => onPreview?.(file.path)}
        className="flex min-w-0 items-center gap-3 rounded-2xl bg-[var(--bg-elevated)] p-3 text-left">
        <FileCard path={file.path} folder={file.folder} />
      </Button>)}
    </div>
  );
}

function UserBubble({ msg }: { msg: AgentMessage }) {
  const safe = redactSecrets(msg.content);
  const { text, reply } = splitMessageReply(safe);
  return (
    <div className="agent-trace-in group flex min-w-0 flex-col items-end gap-1.5" role="group" aria-label="Tú">
      <UserAttachments attachments={msg.attachments} />
      {msg.content && <MessageActions text={safe} side="user" entryId={msg.id}>
        <div className="agent-message-user min-w-0 max-w-[min(36rem,88%)] rounded-2xl px-3.5 py-2.5 text-base leading-relaxed">
          {reply && <blockquote aria-label={`En respuesta a ${reply.author}`} className="agent-message-quote mb-1.5 min-w-0 rounded-lg border-s-2 border-[var(--border-control)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-sm leading-normal">
            <p className="truncate font-medium">{reply.author}</p>
            <p className="truncate text-[var(--text-secondary)]" title={reply.excerpt}>{reply.excerpt}</p>
          </blockquote>}
          {text && <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]"><MentionText text={text} /></p>}
        </div>
      </MessageActions>}
      {safe !== msg.content && <p role="alert" className="max-w-[36rem] text-sm text-[var(--accent-yellow)]">
        Detecté un posible secreto. Quedó en el historial del chat, aunque aquí esté oculto.
        La memoria rechaza las credenciales. Si es real, cámbialo.
      </p>}
    </div>
  );
}

type ActivityEntry =
  | { kind: 'reasoning'; key: string; text: string; ms?: number; streaming: boolean; label?: string }
  | { kind: 'note'; key: string; text: string }
  | { kind: 'call'; key: string; call: AgentToolCall; round: number }
  | { kind: 'panel'; key: string; panel: AgentPanel };
type StepEntry = Exclude<ActivityEntry, { kind: 'panel' }>;

const NEEDS_REVIEW = ['failed', 'interrupted', 'pending'];
const LIVE_TAIL = 3;
const DESTRUCTIVE_COMMAND = new RegExp(String.raw`(?:^\s*|[;|&({]\s*)(?:remove-item|rm|ri|del|erase|rd|rmdir|clear-content|format-volume|clear-disk)\b`
  + String.raw`|\bformat(?:\.com)?\s+[a-z]:|\bgit\s+(?:clean\b|reset\s+--hard\b|checkout\s+--\s)|\[(?:system\.)?io\.(?:file|directory)\]::delete\b`, 'im');

function workDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const count = (n: number, one: string, other: string) => `${n} ${n === 1 ? one : other}`;
function toolFileName({ params }: AgentToolCall): string {
  if (typeof params.path !== 'string') return '';
  return params.path.split(/[\\/]/).pop() || params.path;
}

const fileNames = (verb: string) => (calls: AgentToolCall[]) => {
  const names = [...new Set(calls.map(toolFileName))];
  return names.length <= 2 && names.every(Boolean) ? `${verb} ${names.join(' y ')}` : `${verb} ${count(names.length, 'archivo', 'archivos')}`;
};

const STEP_KINDS: { match: (name: string) => boolean; label: (calls: AgentToolCall[]) => string }[] = [
  { match: (name) => name === 'fs_read', label: fileNames('Leyó') },
  { match: (name) => name === 'fs_edit', label: fileNames('Editó') },
  { match: (name) => name === 'fs_write', label: fileNames('Escribió') },
  { match: (name) => name === 'fs_list', label: (calls) => `Listó ${count(calls.length, 'carpeta', 'carpetas')}` },
  { match: (name) => name === 'fs_search', label: (calls) => `Hizo ${count(calls.length, 'búsqueda', 'búsquedas')}` },
  { match: (name) => name === 'shell_run' || name === 'shell_job_start', label: (calls) => `Ejecutó ${count(calls.length, 'comando', 'comandos')}` },
  { match: (name) => name.startsWith('web_'), label: (calls) => `Hizo ${count(calls.length, 'acción', 'acciones')} en el navegador` },
  { match: (name) => name.startsWith('desktop_') || name.startsWith('cua_'), label: (calls) => `Hizo ${count(calls.length, 'acción', 'acciones')} en el escritorio` },
  { match: (name) => name === 'subagent_run', label: (calls) => `Delegó en ${count(calls.length, 'agente', 'agentes')}` },
  { match: (name) => name === 'skills_list' || name === 'skills_read', label: (calls) => {
    const names = [...new Set(calls.flatMap((call) => (call.name === 'skills_read' ? [skillName(call) ?? 'sin nombre'] : [])))];
    if (names.length === 0) return 'Buscó skills';
    if (names.length > 2) return `Usó ${names.length} skills`;
    return names.length === 1 ? `Usó la skill ${names[0]}` : `Usó las skills ${names.join(' y ')}`;
  } },
  { match: (name) => mcpServer(name) !== null, label: (calls) => {
    const servers = [...new Set(calls.map((call) => mcpServer(call.name)))];
    return servers.length === 1 ? `Usó el conector ${servers[0]}` : `Usó ${servers.length} conectores`;
  } },
  { match: () => true, label: (calls) => `Usó ${count(calls.length, 'herramienta', 'herramientas')}` },
];

export function stepsSummary(calls: AgentToolCall[]): string {
  const groups = new Map<number, AgentToolCall[]>();
  for (const call of calls) {
    if (NON_ACTIVITY_TOOLS.has(call.name)) continue;
    const kind = STEP_KINDS.findIndex((step) => step.match(call.name));
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind)?.push(call);
  }
  if (groups.size === 0) return '';
  const sorted = [...groups].sort((a, b) => b[1].length - a[1].length);
  const shown = sorted.slice(0, sorted.length > 3 ? 2 : 3);
  const labels = shown.map(([kind, group], index) => {
    const label = STEP_KINDS[kind].label(group);
    return index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1);
  });
  const rest = sorted.slice(shown.length).reduce((total, [, group]) => total + group.length, 0);
  if (rest > 0) return `${labels.join(', ')} y ${count(rest, 'paso más', 'pasos más')}`;
  return joinActivityLabels(labels);
}

const NON_ACTIVITY_TOOLS = new Set(['task_plan', 'status_set', 'task_reflect']);

const REFLECTION_PARTS: [string, string][] = [
  ['unexpected_outcome', 'Qué pasó'],
  ['relevant_instructions', 'Qué pidió el usuario'],
  ['analysis', 'Análisis'],
  ['conclusion', 'Conclusión'],
  ['next_step', 'Siguiente paso'],
];

function reflectionText(params: AgentToolCall['params']): string {
  return REFLECTION_PARTS.flatMap(([field, title]) => {
    const value = params[field];
    return typeof value === 'string' && value.trim() ? [`**${title}.** ${value.trim()}`] : [];
  }).join('\n\n');
}

function finishedActivityLabel(steps: string, duration?: number): string {
  return duration ? `${steps} · ${workDuration(duration)}` : steps;
}

function liveActivity(
  entries: ActivityEntry[],
  status: string | null,
  agentName: (agent: string) => string | undefined,
): string {
  const calls = entries.flatMap((entry) => (entry.kind === 'call' ? [entry.call] : []));
  const running = [...calls].reverse().find((call) => call.status === 'running');
  if (running) return liveStatus(activityText(running, false, agentName), status);
  if (calls.some((call) => call.status === 'pending')) return 'Esperando tu aprobación';
  const thought = [...entries].reverse().find((entry) => entry.kind === 'reasoning' && entry.streaming);
  if (thought?.kind === 'reasoning') return thinkingPhrase(thought.key);
  return liveStatus(workingPhrase('working'), status);
}

function activityReasoning(entry: Extract<StepEntry, { kind: 'reasoning' }>, view: TranscriptView, hideReasoning: boolean) {
  if (hideReasoning) return entry.streaming ? <ThinkingStatus seed={entry.key} /> : null;
  if (view === 'normal') return null;
  return <Reasoning text={entry.text} streaming={entry.streaming} ms={entry.ms} label={entry.label} defaultOpen />;
}

function ActivityItem({ entry, onUndo, view, hideReasoning = false }: {
  entry: StepEntry;
  onUndo?: (callId: string) => Promise<void>;
  view: TranscriptView;
  hideReasoning?: boolean;
}) {
  if (entry.kind === 'reasoning') return activityReasoning(entry, view, hideReasoning);
  if (entry.kind === 'note') return <ProgressNote text={entry.text} />;
  if (entry.call.name === 'task_plan') return <p className="text-sm text-[var(--accent-red)]">No se pudo actualizar el progreso interno.</p>;
  return (
    <div>
      {entry.call.recovered && <span className="text-xs text-[var(--text-muted)]">Reintentado</span>}
      <ToolCallStep call={entry.call} verbose={view === 'verbose'} />
      {entry.call.gated && <BrokerReceipt call={entry.call} onUndo={onUndo} />}
    </div>
  );
}

function shouldFoldTerminal(view: TranscriptView, calls: AgentToolCall[]): boolean {
  return view === 'verbose' && calls.some(({ name }) => name === 'shell_run' || name === 'shell_output' || name.startsWith('shell_job_'));
}

function earlierStepCount(entries: StepEntry[], live: boolean, view: TranscriptView): number {
  if (!live || view === 'verbose' || entries.length <= LIVE_TAIL + 1) return 0;
  const firstReview = entries.findIndex((entry) => entry.kind === 'call' && (NEEDS_REVIEW.includes(entry.call.status) || entry.call.gated));
  return Math.min(entries.length - LIVE_TAIL, firstReview === -1 ? Infinity : firstReview);
}

function Activity({ entries, agent, working, answering, duration, startedAt, status = null, onUndo, view, hideReasoning = false }: {
  entries: StepEntry[];
  agent?: AgentIdentity;
  working: boolean;
  answering: boolean;
  duration?: number;
  startedAt?: number;
  status?: string | null;
  onUndo?: (callId: string) => Promise<void>;
  view: TranscriptView;
  hideReasoning?: boolean;
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  const { profiles } = useContext(MentionablesContext);
  const calls = entries.flatMap((entry) => (entry.kind === 'call' ? [entry.call] : []));
  const review = calls.filter((call) => !call.recovered && ['failed', 'interrupted'].includes(call.status)).length;
  const notes = entries.filter((entry) => entry.kind === 'note');
  const latestNote = notes[notes.length - 1];
  const leadNote = view === 'normal' && calls.length > 0 && !calls.some((call) => call.name === 'subagent_run')
    ? latestNote : undefined;
  const detailEntries = leadNote ? entries.filter((entry) => entry !== leadNote) : entries;
  const live = working && !answering;
  const needsAttention = calls.some((call) => (!call.recovered && NEEDS_REVIEW.includes(call.status)) || (live && call.gated));
  const foldTerminal = shouldFoldTerminal(view, calls);
  const open = expanded ?? (!foldTerminal && (view === 'verbose' || (live && !leadNote) || needsAttention));
  const earlier = earlierStepCount(detailEntries, live, view);
  const showDuration = view === 'verbose' && duration && calls.length > 0;
  if (entries.length <= 2 && !leadNote && !foldTerminal && !showDuration) {
    return (
      <div className="w-full space-y-0.5">
        {entries.map((entry) => <ActivityItem key={entry.key} entry={entry} onUndo={onUndo} view={view} hideReasoning={hideReasoning} />)}
      </div>
    );
  }
  const icons = [...new Set(calls.map((call) => (call.name === 'shell_run' ? Terminal : toolIcon(call.name))))].slice(0, 4);
  const steps = [stepsSummary(calls), notes.length > 0 ? count(notes.length, 'nota', 'notas') : ''].filter(Boolean).join(' · ');
  const label = live
    ? liveActivity(entries, status, (agent) => profileName(agent, profiles))
    : finishedActivityLabel(steps, duration);
  return (
    <div className="w-full space-y-1.5">
      {leadNote && <ProgressNote text={leadNote.text} />}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setExpanded(!open)}
        className={`agent-tool-row group ${TASK_ROW} w-fit max-w-full pr-2 text-left hover:text-[var(--text-primary)]`}
      >
        {live ? (agent
          ? <AgentAvatar seed={agent.seed} color={agent.color} mascot={agent.mascot} name={agent.name} size={22} className="shrink-0" isBot={agent.isBot} working />
          : <Loader2 size={14} className="shrink-0 animate-spin text-[var(--text-secondary)]" aria-hidden="true" />)
          : (
            <span className="agent-activity-icons flex shrink-0 items-center" aria-hidden="true">
              {icons.map((Icon, index) => (
                <span key={index} className="flex size-[18px] items-center justify-center rounded-full bg-[var(--bg-input)] text-[var(--text-muted)]">
                  <Icon size={11} />
                </span>
              ))}
            </span>
          )}
        {live ? <ActivityLabel text={label} /> : <span className="min-w-0 truncate">{label}</span>}
        {live && <ElapsedTime since={startedAt} />}
        {review > 0 && <span className="shrink-0 text-[var(--accent-red)]">· {review} por revisar</span>}
        <ChevronRight size={14} className={`shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
      </button>
      {!open && !leadNote && latestNote && <ProgressNote text={latestNote.text} />}
      {open && (
        <div className={`${TASK_BODY} agent-activity-body mt-0.5 space-y-0.5`}>
          {earlier > 0 && (
            <button type="button" aria-expanded={showEarlier} onClick={() => setShowEarlier(!showEarlier)}
              className={`${TASK_ROW} w-fit text-sm text-[var(--text-muted)] hover:text-[var(--text-primary)]`}>
              <ChevronDown size={14} className={`shrink-0 transition-transform duration-200 ${showEarlier ? 'rotate-180' : ''}`} aria-hidden="true" />
              {showEarlier ? 'Ocultar pasos anteriores' : count(earlier, 'paso anterior', 'pasos anteriores')}
            </button>
          )}
          {(showEarlier ? detailEntries : detailEntries.slice(earlier)).map((entry) => <ActivityItem key={entry.key} entry={entry} onUndo={onUndo} view={view} hideReasoning={hideReasoning} />)}
        </div>
      )}
    </div>
  );
}

function turnWorking(messages: AgentMessage[], entries: ActivityEntry[], active?: boolean, closedAt?: number) {
  if (closedAt !== undefined) return false;
  return !!active || messages.some(message => message.partial)
    || entries.some(entry => entry.kind === 'call' && ['running', 'queued'].includes(entry.call.status));
}

function segmentDuration(last: AgentMessage, startedAt?: number, closedAt?: number) {
  if (last.duration_ms !== undefined) return last.duration_ms;
  const end = closedAt ?? last.ts;
  return startedAt !== undefined && end > startedAt ? end - startedAt : undefined;
}

function TurnChanges({ calls }: { calls: AgentToolCall[] }) {
  const files = new Map<string, FileChange>();
  for (const call of calls) {
    const change = call.status === 'done' && typeof call.params.path === 'string' ? fileChange(call.name, call.params) : null;
    if (!change || typeof call.params.path !== 'string') continue;
    const before = files.get(call.params.path);
    files.set(call.params.path, before
      ? { ...before, added: before.added + change.added, removed: before.removed + change.removed }
      : change);
  }
  if (files.size === 0) return null;
  const total = [...files.values()].reduce((sum, change) => ({ ...sum, added: sum.added + change.added, removed: sum.removed + change.removed }),
    { hunks: [], added: 0, removed: 0, whole: false, starts: [] } as FileChange);
  return (
    <section aria-label="Archivos cambiados" className="agent-trace-in w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm leading-relaxed">
      <p className="flex items-center gap-2 text-[var(--text-secondary)]">
        <FilePen size={14} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
        {count(files.size, 'archivo cambiado', 'archivos cambiados')}
        <DiffStats change={total} />
      </p>
      <ul className="mt-1 space-y-0.5">
        {[...files].map(([path, change]) => (
          <li key={path} className="flex min-w-0 items-center gap-2 pl-[21px]">
            <span title={path} className="min-w-0 truncate font-mono text-sm text-[var(--text-secondary)]">{path.split(/[\\/]/).pop() || path}</span>
            <DiffStats change={change} />
          </li>
        ))}
      </ul>
    </section>
  );
}

type AssistantTurnProps = {
  active?: boolean;
  artifactIds?: string[];
  closedAt?: number;
  messages: AgentMessage[];
  panels?: AgentPanel[];
  pendingQuestions?: { items: AgentQuestion[]; onAnswered: () => void };
  sessionId?: string;
  onPanelRespond?: PanelRespond;
  onOpenModule?: (module: string, id?: string) => void;
  view?: TranscriptView;
  agent?: AgentIdentity;
  onUndo?: (callId: string) => Promise<void>;
  startedAt?: number;
  results?: ReactNode;
  hideReasoning?: boolean;
  compact?: boolean;
};

const CONNECTION_LABELS = { google: 'Google', microsoft: 'Microsoft', github: 'GitHub' };

function connectionIssue(call: AgentToolCall) {
  if ((call.channel !== 'cloud' && call.channel !== 'mensajes') || (call.status !== 'failed' && call.status !== 'denied') || !call.result) return null;
  try {
    const result: unknown = JSON.parse(call.result);
    if (!result || typeof result !== 'object' || !('provider' in result) || !('code' in result) ||
        !('error' in result) || typeof result.error !== 'string') return null;
    const { provider, code, error } = result;
    if (provider !== 'google' && provider !== 'microsoft' && provider !== 'github') return null;
    const label = CONNECTION_LABELS[provider];
    switch (code) {
      case 'connection_required': return { provider, error, action: `Conectar ${label}` };
      case 'connection_missing_scopes':
      case 'connection_reauth_required': return { provider, error, action: `Volver a conectar ${label}` };
      case 'connection_unavailable': return { provider, error, action: `Revisar conexión de ${label}` };
      default: return null;
    }
  } catch {
    return null;
  }
}

function markRetries(entries: ActivityEntry[]) {
  const succeeded = new Map<string, number>();
  for (const entry of [...entries].reverse()) {
    if (entry.kind !== 'call') continue;
    const key = JSON.stringify([entry.call.name, Object.entries(entry.call.params).sort(([a], [b]) => a.localeCompare(b))]);
    if (entry.call.status === 'done' && !succeeded.has(key)) succeeded.set(key, entry.round);
    if (entry.call.status === 'failed' && (succeeded.get(key) ?? -1) > entry.round) {
      entry.call = { ...entry.call, recovered: true };
    }
  }
}

function appendMessageText(entries: ActivityEntry[], message: AgentMessage, index: number, answer: AgentMessage | null) {
  if (message.reasoning) {
    entries.push({
      kind: 'reasoning', key: `reasoning-${index}`, text: message.reasoning, ms: message.reasoning_ms,
      streaming: !!message.partial && !message.content && !message.tool_calls?.length,
    });
  }
  if (message.content?.trim() && message !== answer) {
    entries.push({ kind: 'note', key: `note-${index}`, text: message.content });
  }
}

function collectAssistantActivity({
  messages, answer, panels, compact, showConnectionIssues,
}: {
  messages: AgentMessage[];
  answer: AgentMessage | null;
  panels: AgentPanel[];
  compact: boolean;
  showConnectionIssues: boolean;
}) {
  const entries: ActivityEntry[] = [];
  const answered = new Map<string, NonNullable<ReturnType<typeof answeredQuestion>>>();
  const drafts = new Map<string, MailDraftPreview>();
  const discarded = new Set<string>();
  const connectionIssues = new Map<string, NonNullable<ReturnType<typeof connectionIssue>>>();
  const panelsByCall = new Map<string, AgentPanel[]>();
  const includedPanels = new Set<string>();
  for (const panel of panels) {
    const group = panelsByCall.get(panel.call_id);
    if (group) group.push(panel);
    else panelsByCall.set(panel.call_id, [panel]);
  }
  for (const [index, message] of messages.entries()) {
    if (!compact) appendMessageText(entries, message, index, answer);
    for (const call of message.tool_calls ?? []) {
      if (call.name === 'status_set' || (call.name === 'task_plan' && !['failed', 'interrupted', 'denied'].includes(call.status))) continue;
      if (call.name === 'task_reflect') {
        const text = reflectionText(call.params);
        if (!compact && text) entries.push({ kind: 'reasoning', key: call.id, text, streaming: false, label: 'Reflexionó' });
        continue;
      }
      if (call.name === 'mail_draft' && call.status === 'done') {
        const draft = mailDraft(call.result);
        if (draft) { drafts.set(draft.draft_id, draft); continue; }
      }
      if (call.name === 'mail_send' && typeof call.params.draft_id === 'string') {
        drafts.delete(call.params.draft_id);
        if (call.status === 'denied' && /rechazó esta acción/.test(call.result ?? '')) discarded.add('Envío descartado · El borrador sigue en tu cuenta.');
      }
      if (call.name === 'slack_post' && call.status === 'denied' && /rechazó esta acción/.test(call.result ?? '')) {
        discarded.add('Publicación en Slack descartada.');
      }
      const items = answeredQuestion(call);
      if (items) answered.set(call.id, items);
      entries.push({ kind: 'call', key: call.id, call, round: index });
      for (const panel of panelsByCall.get(call.id) ?? []) {
        includedPanels.add(panel.id);
        entries.push({ kind: 'panel', key: `panel-${panel.id}`, panel });
      }
    }
  }
  for (const panel of panels) {
    if (!includedPanels.has(panel.id)) entries.push({ kind: 'panel', key: `panel-${panel.id}`, panel });
  }
  markRetries(entries);
  if (showConnectionIssues) collectConnectionIssues(entries, connectionIssues);
  return { entries, answered, drafts, discarded, connectionIssues };
}

function collectConnectionIssues(entries: ActivityEntry[], issues: Map<string, NonNullable<ReturnType<typeof connectionIssue>>>) {
  for (const entry of entries) {
    if (entry.kind !== 'call' || entry.call.recovered) continue;
    const issue = connectionIssue(entry.call);
    if (issue) issues.set(issue.provider, issue);
  }
}

function foldedProgress(messages: AgentMessage[], entries: StepEntry[], working: boolean) {
  const final = messages[messages.length - 1];
  if (working || !final?.outcome || !final.content || !entries.some(entry => entry.kind === 'call')) return [];
  return messages.slice(0, -1).filter(message => message.content?.trim() && !message.notice);
}

function TurnActivity({ messages, entries, view, hideReasoning, ...activity }: Omit<Parameters<typeof Activity>[0], 'status'> & {
  messages: AgentMessage[];
}) {
  const thought = entries.length === 1 && entries[0].kind === 'reasoning' ? entries[0] : null;
  if (thought) {
    if (hideReasoning || view === 'normal') return thought.streaming ? <ThinkingStatus seed={thought.key} /> : null;
    return <Reasoning text={thought.text} streaming={thought.streaming} ms={thought.ms} label={thought.label} defaultOpen />;
  }
  if (entries.length === 0) return null;
  const turnCalls = messages.flatMap((message) => message.tool_calls ?? []);
  return <Activity {...activity} entries={entries} view={view} hideReasoning={hideReasoning}
    status={turnStatus(messages, turnCalls)} />;
}

const CONTEXT_FALLBACK_PREFIX = '⚠ Contexto compactado con un resumen de emergencia';

function ContextFallbackNotice({ text }: { text: string }) {
  return (
    <details className="group text-sm leading-normal text-[var(--text-secondary)]">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-md py-0.5">
        <TriangleAlert size={14} className="shrink-0 text-[var(--accent-yellow)]" aria-hidden="true" />
        El historial anterior puede estar incompleto
        <ChevronRight size={14} className="shrink-0 group-open:rotate-90" aria-hidden="true" />
      </summary>
      <p className="ml-5 mt-1 max-w-prose break-words">{text.replace(/^⚠\s*/u, '')}</p>
    </details>
  );
}

function CompactAnswer({ message, progress }: { message: AgentMessage; progress: boolean }) {
  const language = useContext(ConversationLanguage);
  const text = progress ? progressText(message.content, language) : message.content;
  return <AssistantAnswer text={text} messageId={message.id} feedbackId={message.ts} streaming={!!message.partial} />;
}

function ProgressNote({ text }: { text: string }) {
  const language = useContext(ConversationLanguage);
  return <AssistantAnswer text={progressText(text, language)} />;
}

function AssistantTurnView(props: AssistantTurnProps) {
  const [message] = props.messages;
  if (props.messages.length === 1 && message.notice && message.content.startsWith(CONTEXT_FALLBACK_PREFIX)) {
    return <><ContextFallbackNotice text={message.content} />{props.results}</>;
  }
  return <AssistantTurnBody {...props} />;
}

function isCardStep(entry: StepEntry): entry is Extract<StepEntry, { kind: 'call' }> {
  return entry.kind === 'call' && entry.call.name === 'living_ui_render';
}

function AssistantTurnBody({ messages, agent, onUndo, startedAt, closedAt, active, artifactIds, results, view = 'normal', panels = [], pendingQuestions, sessionId, onPanelRespond, onOpenModule, hideReasoning = false, compact = hideReasoning && view !== 'verbose' }: AssistantTurnProps) {
  const last = messages[messages.length - 1];
  const answer = last?.content && (!last.tool_calls?.length || last.tool_calls.some((call) => call.name === 'ask_user')) ? last : null;
  const { entries, answered, drafts, discarded, connectionIssues } = collectAssistantActivity({
    messages, answer, panels, compact, showConnectionIssues: !!onOpenModule,
  });
  const steps = entries.filter((entry): entry is StepEntry => {
    if (entry.kind === 'panel') return false;
    if (view === 'verbose' || entry.kind !== 'call' || entry.call.name !== 'ask_user') return true;
    return !answered.has(entry.call.id) && !(pendingQuestions && ['running', 'queued'].includes(entry.call.status));
  });
  const isCard = (panel: AgentPanel) => panel.type === 'page' && panel.props.living_ui !== undefined;
  const panelEntries = entries.flatMap((entry) => (entry.kind === 'panel' && !isCard(entry.panel) ? [entry.panel] : []));
  const cards = panels.filter(isCard);
  const working = turnWorking(messages, entries, active, closedAt);
  const duration = working ? undefined : segmentDuration(last, startedAt, closedAt);
  const inlineCards = sessionId && onPanelRespond && cards.length > 0
    ? cards.map(panel => <PanelRenderer key={panel.id} panel={panel} sessionId={sessionId} onRespond={onPanelRespond} />)
    : null;
  const finalAnswer = compact && !inlineCards ? null : answer;
  const cardSteps = steps.filter(isCardStep);
  const activitySteps = steps.filter(entry => {
    if (entry.kind === 'reasoning') return !hideReasoning || entry.streaming;
    if (view === 'verbose' || !isCardStep(entry)) return true;
    if (entry.call.status === 'running' || entry.call.status === 'queued') return false;
    return entry.call.status !== 'done' || !inlineCards || !cards.some(panel => panel.call_id === entry.call.id);
  });
  const folded = foldedProgress(messages, activitySteps, working);
  return (
    <div className={`agent-trace-in agent-turn group min-w-0 ${compact ? 'agent-turn--compact space-y-1' : 'space-y-2'}`} role="group" aria-label={agent?.name ?? 'Agente'}>
      {!compact && <TurnActivity entries={activitySteps} messages={messages} agent={agent} working={working} answering={!!answer}
        duration={duration} startedAt={startedAt} onUndo={onUndo} view={view} hideReasoning={hideReasoning} />}
      {compact && messages.map((message, index) => (
        <Fragment key={index}>
          {message !== finalAnswer && !folded.includes(message) && message.content?.trim() && <CompactAnswer message={message} progress={message !== answer && !message.notice} />}
          {sessionId && onPanelRespond && panelEntries.filter((panel) => message.tool_calls?.some((call) => call.id === panel.call_id))
            .map((panel) => <PanelRenderer key={panel.id} panel={panel} sessionId={sessionId} onRespond={onPanelRespond} />)}
        </Fragment>
      ))}
      {sessionId && onPanelRespond && panelEntries
        .filter((panel) => !compact || !messages.some((message) => message.tool_calls?.some((call) => call.id === panel.call_id)))
        .map((panel) => <PanelRenderer key={panel.id} panel={panel} sessionId={sessionId} onRespond={onPanelRespond} />)}
      {[...discarded].map(text => <p role="status" key={text}>{text}</p>)}
      {[...drafts].map(([id, draft]) => (
        <section key={id} aria-label="Borrador de correo" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
          <p className="text-base font-medium text-[var(--text-primary)]">Borrador guardado en {draft.provider === 'gmail' ? 'Gmail' : 'Outlook'} · Envío con aprobación</p>
          <p>No se envió el correo al guardar este borrador. Revisa el contenido antes de autorizar el envío.</p>
          <MailDraftContent draft={draft} />
        </section>
      ))}
      {(finalAnswer || inlineCards) && (
        <AssistantAnswer text={finalAnswer?.content ?? ''} messageId={finalAnswer?.id} feedbackId={finalAnswer?.ts} streaming={!!finalAnswer?.partial}>
          {inlineCards}
        </AssistantAnswer>
      )}
      {cardSteps.map(entry => entry.call.status === 'failed'
        && <p key={entry.key} role="alert">No se pudo crear la tarjeta. {errorText(entry.call.result ?? '')}</p>)}
      {cardSteps.some(entry => ['running', 'queued'].includes(entry.call.status) && !cards.some(panel => panel.call_id === entry.call.id))
        && <div role="status" className="agent-panel__skeleton h-36"><span className="sr-only">Generando tarjeta…</span></div>}
      {onOpenModule && [...connectionIssues.values()].map(({ provider, error, action }) => (
        <div key={provider} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] px-3 py-2">
          <p className="min-w-0 break-words text-base text-[var(--text-secondary)]">{error}</p>
          <Button size="sm" variant="secondary" onClick={() => onOpenModule('complementos', provider)}>
            <Plug size={14} aria-hidden="true" />
            {action}
          </Button>
        </div>
      ))}
      {sessionId && !working && (startedAt ?? messages[0]?.ts) !== undefined && (
        <AgentFileCards sessionId={sessionId} artifactIds={artifactIds} since={startedAt ?? messages[0].ts}
          text={messages.map((message) => message.content ?? '').join('\n')} />
      )}
      {[...answered].map(([id, items]) => <AnsweredQuestion key={id} items={items} />)}
      {pendingQuestions?.items.map((question) => <QuestionCard key={question.id} question={question} onAnswered={pendingQuestions.onAnswered} />)}
      {!compact && !working && steps.length > 2 && <TurnChanges calls={steps.flatMap((entry) => (entry.kind === 'call' ? [entry.call] : []))} />}
      {results}
    </div>
  );
}

export function sameItems<T>(left: readonly T[] | undefined, right: readonly T[] | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((item, index) => item === right[index]);
}

function sameAgent(left: AgentIdentity | undefined, right: AgentIdentity | undefined): boolean {
  return left === right || (
    left?.seed === right?.seed && left?.name === right?.name && left?.color === right?.color && left?.mascot === right?.mascot && left?.isBot === right?.isBot
  );
}

function sameAssistantActions(prev: AssistantTurnProps, next: AssistantTurnProps): boolean {
  return prev.onUndo === next.onUndo && prev.onPanelRespond === next.onPanelRespond
    && prev.onOpenModule === next.onOpenModule;
}

function sameSegment(prev: AssistantTurnProps, next: AssistantTurnProps): boolean {
  return prev.startedAt === next.startedAt && prev.closedAt === next.closedAt &&
    prev.active === next.active && sameItems(prev.artifactIds, next.artifactIds);
}

function sameAssistantTurn(prev: AssistantTurnProps, next: AssistantTurnProps): boolean {
  return sameItems(prev.messages, next.messages)
    && sameItems(prev.panels, next.panels)
    && sameItems(prev.pendingQuestions?.items, next.pendingQuestions?.items)
    && prev.pendingQuestions?.onAnswered === next.pendingQuestions?.onAnswered
    && prev.sessionId === next.sessionId
    && sameAssistantActions(prev, next)
    && prev.view === next.view
    && sameAgent(prev.agent, next.agent)
    && sameSegment(prev, next)
    && prev.results === next.results
    && prev.compact === next.compact
    && prev.hideReasoning === next.hideReasoning;
}

export const AssistantTurn = memo(AssistantTurnView, sameAssistantTurn);

function MessageRowView({ msg, agent, onUndo }: {
  msg: AgentMessage;
  agent?: AgentIdentity;
  onUndo?: (callId: string) => Promise<void>;
}) {
  if (msg.role === 'tool_result') return null;
  return msg.role === 'user' ? <UserBubble msg={msg} /> : <AssistantTurn messages={[msg]} agent={agent} onUndo={onUndo} />;
}

export const MessageRow = memo(MessageRowView, (prev, next) =>
  prev.msg === next.msg && sameAgent(prev.agent, next.agent) && prev.onUndo === next.onUndo);

type ApprovalModel = ReturnType<typeof approvalPresentation>;
type ApprovalInfo = { approval: AgentApproval; model: ApprovalModel };

function ApprovalEvidence({ approval, model }: ApprovalInfo) {
  const { params } = approval;
  const { shell, grouped, sending, facts } = model;
  return (
    <>
      {shell && <p className="flex gap-2 text-sm leading-normal text-[var(--text-secondary)]">
        <TriangleAlert size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-[var(--accent-yellow)]" />
        <span>
          Este comando puede acceder al equipo completo con tus permisos, fuera de las carpetas adjuntas.
        </span>
      </p>}
      {typeof params.command === 'string' && DESTRUCTIVE_COMMAND.test(params.command) && <p className="flex gap-2 text-sm leading-normal text-[var(--accent-red)]">
        <TriangleAlert size={14} aria-hidden="true" className="mt-[3px] shrink-0" />
        <span>Este comando elimina o descarta archivos y Antares no puede deshacerlo. Comprueba las rutas antes de permitirlo.</span>
      </p>}
      <p className="break-words text-sm text-[var(--text-secondary)]">
        {approval.rule_label && <>{approval.rule_label} · </>}
        {grouped ? 'Revisa cada archivo antes de confirmar.' : approval.undo_possible ? approvalCopy.undo : approvalCopy.noUndo}
        {!grouped && !approval.risk && ' ' + approvalCopy.unknownRisk}
      </p>
      {Array.isArray(params.values) && <ToolCode label="Valores que se escribirán">{JSON.stringify(params.values, null, 2)}</ToolCode>}
      {typeof params.json_body === 'string' && <ToolCode label="Contenido de la solicitud">{params.json_body}</ToolCode>}
      {approval.method === 'skill_create' && <p>Se guardará en la biblioteca local de habilidades de Antares.</p>}
      {!grouped && approval.risk && (
        <p className={`text-sm leading-normal ${approval.risk === 'low' ? 'text-[var(--text-secondary)]' : approval.risk === 'high' ? 'text-[var(--accent-red)]' : 'text-[var(--accent-yellow)]'}`}>
          Riesgo {approvalCopy.risk[approval.risk]}{approval.risk_reason && ' · ' + approval.risk_reason}
        </p>
      )}
      {approval.security_review?.reason && approval.security_review.verdict !== 'ok' && (
        <p
          className={`text-sm leading-normal ${approval.security_review.verdict === 'block' ? 'text-[var(--accent-red)]' : 'text-[var(--accent-yellow)]'}`}
        >
          Revisor de seguridad · {approval.security_review.reason}
        </p>
      )}
      {!grouped && !sending && (typeof params.command === 'string' || facts.length > 0) && (
        <ul className="space-y-0.5 rounded-lg bg-[var(--bg-base)] px-3 py-2 font-mono text-xs leading-relaxed text-[var(--text-secondary)]">
          {typeof params.command === 'string' && (
            <li className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-[var(--text-primary)]"><span aria-hidden="true" className="select-none text-[var(--text-muted)]">$ </span><span>{params.command}</span></li>
          )}
          {facts.map((fact) => <li key={fact} className="break-all">{fact}</li>)}
        </ul>
      )}
    </>
  );
}

function ApprovalDetails({ approval, model }: ApprovalInfo) {
  const { params } = approval;
  const { grouped, change, draft, action } = model;
  return (
    <>
      {approval.method === 'skill_create' && typeof params.content === 'string' && (
        <div className="space-y-1">
          <p className="text-xs leading-normal text-[var(--text-muted)]">Instrucciones que se guardarán (visibles completas antes de aprobar)</p>
          <ToolCode label="Instrucciones de la skill">{params.content}</ToolCode>
        </div>
      )}
      {!grouped && change && (
        <div className="space-y-1">
          <p className="flex items-center gap-2 text-xs leading-normal text-[var(--text-muted)]">
            {change.whole ? 'Contenido que se escribirá' : 'Cambios que se aplicarán'}
            <DiffStats change={change} />
          </p>
          <FileDiff change={change} className="max-h-56" />
        </div>
      )}
      <details className="group text-xs text-[var(--text-muted)]">
        <summary aria-label="Ver detalles de la acción" className="flex w-fit cursor-pointer list-none items-center gap-1 transition-colors hover:text-[var(--text-secondary)]">
          <ChevronRight size={12} className="transition-transform duration-200 group-open:rotate-90" />
          Detalles
        </summary>
        <p className="mt-1.5 leading-snug text-[var(--text-secondary)]">
          {action ? 'Confirma la acción en la parte inferior de Antares.' : 'Revisa los detalles antes de permitir esta acción.'}
          {' '}Rechazar la omite e informa al agente.
        </p>
        <code className="mt-1 block text-xs">{approval.method}</code>
        {draft && <MailDraftContent draft={draft} />}
        {Object.keys(params).length > 0 && (
          <pre className="agent-terminal mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-lg p-2 text-xs text-[var(--text-secondary)]">
            {JSON.stringify(params, null, 2)}
          </pre>
        )}
      </details>
    </>
  );
}

export function ApprovalCard({
  approval,
  busy,
  decision,
  onDecide,
  onRule,
}: {
  approval: AgentApproval;
  busy: boolean;
  decision?: 'approve' | 'deny';
  onDecide: (id: string, ok: boolean, opts?: Parameters<typeof agentApi.agentApprove>[1]) => void;
  onRule?: (channel: AgentChannel, rule: AgentDecisionRule, reason?: string) => void;
}) {
  const model = approvalPresentation(approval, !!onRule);
  const { sendingMail, sending, grouped, shell, draft, alwaysDomain, appGrant, action, ruleChannel,
    channel, fileWrite, ruleButtons, temporary, allowRule, hint, confirm } = model;
  const [selected, setSelected] = useState(() => [approval.call_id, ...(approval.batch ?? []).map(item => item.call_id)]);
  const [reason, setReason] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const lock = useRef(false);
  useEffect(() => { if (!busy) lock.current = false; }, [busy, approval.id]);
  function submit(ok: boolean, options?: Parameters<typeof agentApi.agentApprove>[1]) {
    if (lock.current || busy) return;
    lock.current = true;
    const message = ok && sending && form.current ? editedMessage(form.current, sendingMail) : undefined;
    if (!ok && reason.trim()) onDecide(approval.id, false, { reason: reason.trim() });
    else if (message) onDecide(approval.id, true, { message });
    else if (ok && grouped) onDecide(approval.id, true, { selected });
    else if (options) onDecide(approval.id, ok, options);
    else onDecide(approval.id, ok);
  }
  const [remember, setRemember] = useState(false);
  const Icon = shell ? Terminal
    : Object.prototype.hasOwnProperty.call(TOOL_ICONS, approval.method) ? TOOL_ICONS[approval.method] : ShieldCheck;
  return (
    <div role="group" aria-label="Confirmación de acción" className="agent-approval agent-trace-in">
      <div className="w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="min-w-0 space-y-2.5 p-3 pb-2">
          <div className="flex items-start gap-2.5">
            <Icon size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--text-secondary)]" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-medium leading-relaxed text-[var(--text-primary)]">{action ?? 'Acción sin descripción disponible'}</p>
              <p className="flex min-w-0 items-center gap-1.5 text-xs leading-normal text-[var(--text-muted)]">
                <span role={decision ? 'status' : undefined} aria-label={decision ? 'Estado de la aprobación' : undefined} className="shrink-0">
                  {decision === 'approve' ? 'Esperando confirmación…' : decision === 'deny' ? 'Rechazando…' : 'Aprobación necesaria'}
                </span>
                {channel && <><span aria-hidden="true">·</span><span className="truncate">{channel}</span></>}
              </p>
            </div>
          </div>
          <ApprovalEvidence approval={approval} model={model} />
          {sending && (!sendingMail || draft) && (
            <form ref={form} onSubmit={event => event.preventDefault()}>
              <MessageFields approval={approval} />
            </form>
          )}
          {grouped && <FileSelection approval={approval} selected={selected} setSelected={setSelected} />}
          <ApprovalDetails approval={approval} model={model} />
          <input className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-sm"
            aria-label="Qué hacer en su lugar" placeholder={approvalCopy.alternative}
            value={reason} disabled={busy} maxLength={1000} onChange={event => setReason(event.target.value)} />
          {temporary && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => submit(true, { temporary: true })}>
                {approvalCopy.temporary}
              </Button>
              <span className="break-all">{action} · {approval.temporary_scope} · Solo en este chat</span>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2 px-3 pb-3">
          <div className="mr-auto flex min-w-0 flex-wrap items-center gap-1 text-[var(--text-muted)]">
            {ruleButtons && ruleChannel && (
              <>
                {allowRule && (
                  <Button size="sm" variant="ghost" className="!text-xs !text-[var(--text-muted)] hover:!text-[var(--text-primary)]"
                    aria-label={fileWrite ? undefined : `Permitir siempre este canal en esta conversación: ${channel}`}
                    disabled={busy || !!decision} onClick={() => onRule?.(ruleChannel, 'allow')}>
                    {fileWrite ? 'Permitir archivos en este chat' : 'Siempre en este chat'}
                  </Button>
                )}
                <Button size="sm" variant="ghost" className="!text-xs !text-[var(--text-muted)] hover:!text-[var(--text-primary)]"
                  aria-label="Bloquear este canal en esta conversación"
                  disabled={busy || !!decision} onClick={() => reason.trim() ? onRule?.(ruleChannel, 'deny', reason.trim()) : onRule?.(ruleChannel, 'deny')}>
                  Bloquear en este chat
                </Button>
              </>
            )}
            {alwaysDomain ? (
              <label className="flex cursor-pointer items-center gap-2 px-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                <Toggle checked={remember} disabled={busy} aria-label={`Permitir siempre en ${alwaysDomain}`}
                  onChange={setRemember} />
                Permitir siempre en {alwaysDomain}
              </label>
            ) : !ruleButtons && (
              <span className="px-1 text-xs leading-relaxed">{hint}</span>
            )}
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <Button size="sm" variant="ghost" aria-label={sending ? undefined : "Rechazar esta acción"} disabled={busy} onClick={() => submit(false)}>
              {decision === 'deny' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
              {sending ? 'Descartar' : 'Rechazar'}
            </Button>
            {appGrant && (
              <Button size="sm" variant="secondary" aria-label={`Permitir esta acción y las siguientes sobre ${appGrant} durante la sesión`} disabled={busy}
                onClick={() => submit(true, { grantApp: true })}>
                {decision === 'approve' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                Siempre esta app
              </Button>
            )}
            <Button size="sm" aria-label={shell ? 'Revisar comando de PowerShell' : undefined} disabled={busy || (sendingMail && !draft) || (grouped && !selected.length)}
              onClick={() => submit(true, alwaysDomain ? { remember } : undefined)}>
              {decision === 'approve' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
              {confirm}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ToolGroup({ label, names, enabledNames, onToggle, disabled, expanded }: {
  label: string;
  names: string[];
  enabledNames?: Set<string>;
  onToggle?: (name: string, enabled: boolean) => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
  if (names.length === 0) return null;
  return (
    <details open={expanded || undefined} className="group">
      <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-md px-1.5 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]">
        <ChevronRight size={12} className="shrink-0 transition-transform group-open:rotate-90" />
        {label}
        <span className="ml-auto text-xs font-normal tabular-nums text-[var(--text-muted)]">{names.length}</span>
      </summary>
      <ul className="space-y-1 pb-1.5 pl-6 pr-1.5 pt-0.5">
        {names.map((n) => (
          <li key={n} className="flex items-center gap-2 text-sm text-[var(--text-secondary)]" title={n}>
            <span className="min-w-0 flex-1 truncate">{methodLabel(n)}</span>
            {onToggle && <Toggle checked={enabledNames?.has(n) ?? true} onChange={(enabled) => onToggle(n, enabled)} disabled={disabled} aria-label={`Habilitar ${n}`} />}
          </li>
        ))}
      </ul>
    </details>
  );
}
