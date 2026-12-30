import approvalCopy from '../../../../shared/agent-approval-copy.json';
import { editedMessage, FileSelection, MessageFields } from './ApprovalFields';
import { Fragment, memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  Ban,
  BookOpen,
  Camera,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Download,
  FilePen,
  FileText,
  FolderOpen,
  Globe,
  Hand,
  Keyboard,
  ListChecks,
  Loader2,
  Monitor,
  Mouse,
  Move,
  MousePointerClick,
  Network,
  Package,
  Plug,
  RotateCw,
  Search,
  ShieldCheck,
  Terminal,
  TriangleAlert,
  Upload,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { agentApi, AgentApproval, AgentArtifact, AgentChannel, AgentMessage, AgentPanel, AgentQuestion, AgentToolCall, MailDraftPreview, AgentDecisionRule } from '../../api/agentApi';
import Button from '../ui/Button';
import Toggle from '../ui/Toggle';
import AgentAvatar from './AgentAvatar';
import BrokerReceipt from './BrokerReceipt';
import { DiffStats, FileChangeStep, FileDiff } from './FileDiff';
import { fileChange, parseUnifiedDiff } from './diffLines';
import type { FileChange } from './diffLines';
import CopyButton from './CopyButton';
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
import SubagentTrace from './SubagentTrace';
import { channelLabel } from './channels';
import { METHOD_LABELS, mcpServer, methodLabel } from './methodLabels';
import { ConversationLanguage, progressText, activityText, joinActivityLabels, liveStatus, thinkingPhrase, turnStatus, workingPhrase } from './statusPhrase';
import ActivityLabel, { ElapsedTime } from './ActivityLabel';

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

const CALL_STATUS_LABEL: Record<string, string> = {
  queued: 'en cola',
  pending: 'esperando aprobación',
  done: 'ejecutada',
  denied: 'rechazada',
  running: 'ejecutando',
  failed: 'fallida',
  submitted: 'enviada · comprueba el resultado',
  interrupted: 'interrumpida · comprueba el resultado',
};

const TOOL_ICONS: Record<string, LucideIcon> = {
  fs_list: FolderOpen,
  fs_read: FileText,
  fs_search: Search,
  fs_write: FilePen,
  fs_edit: FilePen,
  web_open: Globe,
  web_read: BookOpen,
  web_screenshot: Camera,
  web_back: ArrowLeft,
  web_forward: ArrowRight,
  web_reload: RotateCw,
  web_handover: Hand,
  web_text: FileText,
  web_console: Terminal,
  web_network: Network,
  web_click: MousePointerClick,
  web_type: Keyboard,
  web_key: Keyboard,
  web_download: Download,
  web_upload: Upload,
  web_scroll: Mouse,
  web_hover: MousePointerClick,
  web_wait: Loader2,
  web_select: ListChecks,
  web_check: CircleCheck,
  web_fill: FilePen,
  web_find: Search,
  web_drag: Move,
  desktop_observe: Monitor,
  desktop_click: MousePointerClick,
  desktop_type: Keyboard,
  desktop_key: Keyboard,
  desktop_scroll: Mouse,
  desktop_launch: AppWindow,
  desktop_focus: AppWindow,
  cua_click: MousePointerClick,
  cua_type_text: Keyboard,
  cua_press_key: Keyboard,
  cua_hotkey: Keyboard,
  cua_scroll: Mouse,
  cua_drag: Mouse,
  cua_set_value: Keyboard,
  cua_invoke_menu: MousePointerClick,
  cua_list_windows: AppWindow,
  cua_list_apps: AppWindow,
  cua_window_state: Monitor,
  cua_zoom: Search,
  cua_launch_app: AppWindow,
  cua_bring_to_front: AppWindow,
  tools_load: Package,
  skills_list: BookOpen,
  skills_read: BookOpen,
};

function skillName(call: AgentToolCall): string | null {
  try {
    const data: unknown = call.result ? JSON.parse(call.result) : null;
    if (data && typeof data === 'object' && 'name' in data && typeof data.name === 'string' && data.name) return data.name;
  } catch {}
  return typeof call.params.skill_id === 'string' ? call.params.skill_id : null;
}

const toolIcon = (name: string): LucideIcon => TOOL_ICONS[name] ?? (mcpServer(name) ? Plug : Wrench);

const KEY_PARAMS = ['path', 'url', 'query', 'target', 'title', 'keys', 'text', 'name', 'skill_id', 'id'];

function keyArgument(params: Record<string, unknown>): string | null {
  for (const key of KEY_PARAMS) {
    const value = params[key];
    if (typeof value === 'string' && value.trim()) return value.replace(/\s+/g, ' ').trim();
  }
  return null;
}

function prettyJson(text: string): string {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === 'string') return value;
    return JSON.stringify(value, null, 2).replace(/(?<!\\)((?:\\\\)*)\\n/g, '$1\n');
  } catch {
    return text;
  }
}

function errorText(text: string): string {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && 'error' in value && typeof value.error === 'string') {
      const details = Object.entries(value).filter(([key]) => key !== 'error').map(([key, item]) => `${key}: ${typeof item === 'string' ? item : JSON.stringify(item)}`);
      return [value.error, details.join('\n')].filter(Boolean).join('\n\n');
    }
  } catch {
    return text;
  }
  return prettyJson(text);
}

function ToolCode({ label, children, tone }: { label: string; children: string; tone?: 'error' }) {
  return (
    <div className="group/code">
      <div className="mb-1 flex items-center justify-between text-xs font-medium text-[var(--text-muted)]">
        {label}
        <CopyButton text={children} label={`Copiar ${label.toLowerCase()}`} className="group-hover/code:opacity-100" />
      </div>
      <pre className={`max-h-64 overflow-auto whitespace-pre-wrap rounded-lg px-3 py-2 ${tone === 'error'
        ? 'bg-[color:color-mix(in_srgb,var(--accent-red)_9%,transparent)] break-words font-sans text-sm leading-relaxed text-[var(--accent-red)]'
        : 'agent-terminal break-all font-mono text-xs leading-relaxed text-[var(--text-secondary)]'}`}>
        {children}
      </pre>
    </div>
  );
}

function SkillOutput({ method, result }: { method: string; result: string }) {
  const fallback = <ToolCode label="Salida">{prettyJson(result)}</ToolCode>;
  let data: unknown;
  try { data = JSON.parse(result); } catch { return fallback; }
  if (!data || typeof data !== 'object' || 'error' in data) return fallback;
  const original = (
    <details>
      <summary className="cursor-pointer text-sm text-[var(--text-secondary)]">Datos originales</summary>
      <ToolCode label="JSON">{result}</ToolCode>
    </details>
  );
  const notice = 'notice' in data && typeof data.notice === 'string' ? data.notice : null;
  if (method === 'skills_list' && 'skills' in data && Array.isArray(data.skills)
    && 'total' in data && typeof data.total === 'number' && 'truncated' in data && typeof data.truncated === 'boolean'
    && 'library' in data && typeof data.library === 'string' && 'warnings' in data && Array.isArray(data.warnings)) {
    const skills = data.skills.map((skill: unknown) => {
      if (!skill || typeof skill !== 'object' || !('id' in skill) || typeof skill.id !== 'string'
        || !('name' in skill) || typeof skill.name !== 'string' || !('description' in skill) || typeof skill.description !== 'string'
        || !('location' in skill) || typeof skill.location !== 'string') return null;
      return { id: skill.id, name: skill.name, description: skill.description, location: skill.location };
    });
    const warnings: unknown[] = data.warnings;
    if (!skills.every((skill) => skill !== null) || !warnings.every((warning) => typeof warning === 'string')) return fallback;
    return (
      <div className="space-y-2 text-sm leading-relaxed text-[var(--text-secondary)]">
        <p className="font-medium">{skills.length} de {data.total} skills{data.truncated ? ' · catálogo parcial' : ''}</p>
        {skills.length === 0 ? <p>No se encontraron skills en los recursos autorizados.</p> : (
          <ul className="space-y-2">
            {skills.map((skill) => <li key={skill.id} className="break-words">
              <p className="font-medium text-[var(--text-primary)]">{skill.name}</p>
              <p>{skill.description}</p>
              <p className="break-all font-mono text-xs">{skill.location}</p>
            </li>)}
          </ul>
        )}
        <p className="break-all">Biblioteca local: {data.library}</p>
        {warnings.map((warning, index) => <p key={index} className="break-words">{warning}</p>)}
        {notice && <p className="break-words">{notice}</p>}
        {original}
      </div>
    );
  }
  if (method === 'skills_read' && 'name' in data && typeof data.name === 'string'
    && 'file_path' in data && typeof data.file_path === 'string' && 'content' in data && typeof data.content === 'string'
    && 'offset' in data && typeof data.offset === 'number' && 'total_chars' in data && typeof data.total_chars === 'number'
    && 'next_offset' in data && (data.next_offset === null || typeof data.next_offset === 'number')) {
    return (
      <div className="space-y-2 text-sm leading-relaxed text-[var(--text-secondary)]">
        <p className="break-words font-medium text-[var(--text-primary)]">{data.name}</p>
        <p className="break-all font-mono text-xs">{data.file_path}</p>
        <p>Desde el carácter {data.offset} de {data.total_chars}</p>
        <ToolCode label="Contenido">{data.content}</ToolCode>
        <p>{data.next_offset === null ? `Fin del archivo · ${data.total_chars} caracteres en total` : `Lectura parcial · siguiente offset: ${data.next_offset}`}</p>
        {notice && <p className="break-words">{notice}</p>}
        {original}
      </div>
    );
  }
  return fallback;
}

const TASK_ROW = 'flex min-h-6 max-w-full items-center gap-2 py-0.5 text-base leading-relaxed text-[var(--text-secondary)]';
const TASK_BODY = 'ml-[6.5px] border-l border-[var(--border-subtle)] pl-[15px]';

const TERMINAL_VERB: Record<string, string> = {
  running: 'Ejecutando',
  done: 'Ejecutó',
  failed: 'Falló',
  denied: 'No ejecutó',
  interrupted: 'Interrumpió',
};

function shellOutput(result: string | null | undefined) {
  if (!result) return null;
  try {
    const data = JSON.parse(result) as { exit_code?: unknown; stdout?: unknown; stderr?: unknown; error?: unknown; duration_s?: unknown };
    const clean = (part: unknown) => (typeof part === 'string' ? part.replace(/\n+$/, '') : '');
    const stdout = clean(data.stdout);
    const errors = [clean(data.stderr), clean(data.error)].filter(Boolean).join('\n');
    return {
      exit: typeof data.exit_code === 'number' ? data.exit_code : null,
      text: [stdout, errors].filter(Boolean).join('\n'),
      errorFrom: errors ? (stdout ? stdout.split('\n').length : 0) : Infinity,
      duration: typeof data.duration_s === 'number' ? data.duration_s : null,
    };
  } catch {
    return { exit: null, text: result, errorFrom: Infinity, duration: null };
  }
}

function Elapsed({ since }: { since?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  if (!since) return null;
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return <span className="shrink-0 text-sm tabular-nums text-[var(--text-muted)]" aria-label={`En curso desde hace ${seconds} s`}>{seconds} s</span>;
}

function unrecovered(call: AgentToolCall, failed: boolean) { return !call.recovered && failed; }

function stepStatus(call: AgentToolCall) {
  return call.recovered ? null : CALL_STATUS_LABEL[call.status] ?? call.status;
}

function exitColor(call: AgentToolCall, failed: boolean) {
  if (call.recovered) return 'text-[var(--text-muted)]';
  return failed ? 'text-[var(--accent-red)]' : 'text-[var(--accent-green)]';
}

function TerminalStep({ call, verbose }: { call: AgentToolCall; verbose?: boolean }) {
  const command = typeof call.params.command === 'string' ? call.params.command : '';
  const output = shellOutput(call.result);
  const live = call.status === 'running';
  const [open, setOpen] = useState(verbose || live);
  const [seen, setSeen] = useState(call.status);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  if (seen !== call.status) {
    setSeen(call.status);
    if (call.status === 'running') setOpen(true);
  }
  const exitFailed = output?.exit != null && output.exit !== 0;
  const failed = unrecovered(call, Boolean(call.status === 'failed' || call.status === 'denied' || exitFailed));
  const text = output ? output.text : (call.output ?? '').replace(/\n+$/, '');
  const lines = text ? text.split('\n') : [];
  const logRef = useRef<HTMLDivElement>(null);
  const followOutputRef = useRef(true);
  useEffect(() => {
    if (logRef.current && followOutputRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [open, text]);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { if (!open) followOutputRef.current = true; setOpen(!open); }}
        className={`agent-tool-row group ${TASK_ROW} w-full text-left`}
      >
        {live ? <Loader2 size={14} className="shrink-0 animate-spin text-[var(--text-secondary)]" aria-hidden="true" />
          : <Terminal size={14} className={`shrink-0 ${failed ? 'text-[var(--accent-red)]' : 'text-[var(--text-muted)]'}`} aria-hidden="true" />}
        <span title={command} className={`min-w-0 truncate transition-colors ${failed ? 'text-[var(--accent-red)]' : 'group-hover:text-[var(--text-primary)]'}`}>
          {TERMINAL_VERB[call.status] ? `${TERMINAL_VERB[call.status]} ` : ''}<span className="font-mono text-sm">{command}</span>
        </span>
        {call.gated && <ShieldCheck size={12} className="shrink-0 text-[var(--text-muted)]" aria-label="Acción sensible" />}
        {!TERMINAL_VERB[call.status] && <span className="shrink-0 text-sm text-[var(--text-muted)]">{CALL_STATUS_LABEL[call.status] ?? call.status}</span>}
        {exitFailed && <span className="shrink-0 text-sm text-[var(--accent-red)]">código {output?.exit}</span>}
        {output?.duration != null && !live && <span className="shrink-0 text-sm tabular-nums text-[var(--text-muted)]">{output.duration} s</span>}
        {live && <Elapsed since={call.started_at} />}
        <ChevronRight size={14} className={`shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
      </button>
      <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
      <div className="agent-subagent-body overflow-hidden" inert={!open} aria-hidden={!open}>
      {mounted && (
        <div className={`${TASK_BODY} group/term mb-1.5 mt-1`}>
          <div className="agent-terminal overflow-hidden rounded-lg">
            <div className="flex min-h-7 items-center gap-2 px-3 text-xs text-[var(--text-muted)]">
              <Terminal size={12} className="shrink-0" aria-hidden="true" />
              <span className="shrink-0 font-medium">Terminal</span>
              {typeof call.params.cwd === 'string' && <span className="min-w-0 truncate font-mono" title={call.params.cwd}>{call.params.cwd}</span>}
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                {live ? <span className="agent-shimmer">en curso</span>
                  : output?.exit != null && <span className={`agent-terminal-exit ${exitColor(call, exitFailed)}`}>salida {output.exit}</span>}
                {!live && output?.text && <CopyButton text={output.text} label="Copiar salida" className="group-hover/term:opacity-100" />}
              </span>
            </div>
            <div ref={logRef} role="log" aria-label={`Salida de ${command}`} aria-busy={live} data-live={live || undefined}
              onScroll={(event) => { const log = event.currentTarget; followOutputRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48; }}
              className="max-h-72 overflow-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-[var(--text-secondary)]">
              <div className="whitespace-pre-wrap break-all text-[var(--text-primary)]"><span className="select-none text-[var(--accent-green)]">$ </span>{command}</div>
              {lines.map((line, i) => (
                <div key={i} className={`agent-terminal-line whitespace-pre-wrap break-all ${unrecovered(call, !!output && i >= output.errorFrom) ? 'text-[var(--accent-red)]' : ''}`}>{line || ' '}</div>
              ))}
              {live && <span className="agent-terminal-cursor" aria-hidden="true" />}
            </div>
          </div>
        </div>
      )}
      </div>
      </div>
    </div>
  );
}

const MEMORY_WRITE_KIND: Record<string, string> = { preference: 'Preferencia', fact: 'Hecho', journal: 'Diario', procedure: 'Procedimiento' };

function memoryWriteItem(call: AgentToolCall): { kind: string; title: string; essential: boolean } | null {
  if (call.status !== 'done' || !call.result) return null;
  try {
    const parsed = JSON.parse(call.result) as { remembered?: { kind?: string; title?: string; essential?: boolean }; learned?: { kind?: string; title?: string } };
    const item = parsed.remembered ?? parsed.learned;
    if (!item || typeof item.title !== 'string' || !item.title) return null;
    const kind = typeof item.kind === 'string' && MEMORY_WRITE_KIND[item.kind] ? item.kind : call.name === 'procedure_learn' ? 'procedure' : 'fact';
    return { kind, title: item.title, essential: (parsed.remembered as { essential?: boolean } | undefined)?.essential === true };
  } catch {
    return null;
  }
}

function MemoryChangeStep({ call }: { call: AgentToolCall }) {
  const item = memoryWriteItem(call);
  if (!item) return null;
  const verb = call.name === 'procedure_learn' ? 'Procedimiento aprendido' : 'Recuerdo guardado';
  return (
    <div className="flex min-w-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1.5 text-sm" aria-label={`${verb}: ${item.title}`}>
      <BookOpen size={14} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
      <span className="shrink-0 text-[var(--text-muted)]">{verb}</span>
      <span className="shrink-0 text-[var(--text-muted)]">·</span>
      <span className="shrink-0 text-[var(--text-secondary)]">{MEMORY_WRITE_KIND[item.kind]}</span>
      {item.essential && <span className="shrink-0 rounded-sm bg-[var(--bg-input)] px-1 text-2xs uppercase tracking-eyebrow text-[var(--text-secondary)] font-semibold">Fijado</span>}
      <span className="min-w-0 truncate font-medium text-[var(--text-primary)]" title={item.title}>{item.title}</span>
    </div>
  );
}

function mailDraft(result?: string | null): MailDraftPreview | undefined {
  if (!result) return undefined;
  try {
    const data: { mail_draft?: Partial<MailDraftPreview> } = JSON.parse(result);
    const draft = data?.mail_draft;
    if (!draft || typeof draft.draft_id !== 'string' || (draft.provider !== 'gmail' && draft.provider !== 'outlook') ||
      typeof draft.account !== 'string' || typeof draft.subject !== 'string' || typeof draft.body !== 'string' ||
      (draft.body_type !== 'text' && draft.body_type !== 'html') || typeof draft.sha256 !== 'string' ||
      !Array.isArray(draft.to) || !Array.isArray(draft.cc) || !Array.isArray(draft.bcc) ||
      ![...draft.to, ...draft.cc, ...draft.bcc].every((address) => typeof address === 'string') ||
      !Array.isArray(draft.attachments) || !draft.attachments.every((file) => file &&
        typeof file.name === 'string' && typeof file.type === 'string' &&
        typeof file.size === 'number' && typeof file.sha256 === 'string')) return undefined;
    return { ...draft, draft_id: draft.draft_id, provider: draft.provider, account: draft.account,
      to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body, body_type: draft.body_type,
      attachments: draft.attachments, sha256: draft.sha256 };
  } catch { return undefined; }
}

function MailDraftContent({ draft }: { draft: MailDraftPreview }) {
  const facts = [
    ['Cuenta', draft.account],
    ['Para', draft.to.join(', ')],
    ['Cc', draft.cc.join(', ')],
    ['Cco', draft.bcc.join(', ')],
    ['Asunto', draft.subject || '(Sin asunto)'],
  ];
  return (
    <div className="space-y-2 text-sm text-[var(--text-secondary)]">
      <dl className="space-y-1 break-words">
        {facts.filter(([, value]) => value).map(([label, value]) => (
          <div key={label}><dt className="inline font-medium">{label}</dt>{' · '}<dd className="inline">{value}</dd></div>
        ))}
      </dl>
      <ToolCode label={draft.body_type === 'html' ? 'Cuerpo (HTML)' : 'Cuerpo'}>{draft.body}</ToolCode>
      <p className="font-medium">Adjuntos</p>
      {draft.attachments.length ? (
        <ul className="space-y-1">
          {draft.attachments.map((file, index) => (
            <li key={index} className="break-words">{file.name} · {file.size} B <code className="block break-all">{file.sha256}</code></li>
          ))}
        </ul>
      ) : <p>Ninguno</p>}
      <p className="break-all">SHA-256 <code>{draft.sha256}</code></p>
    </div>
  );
}

function toolRoute(call: AgentToolCall) {
  if (call.name === 'web_handover') return 'Navegador · Paso manual en la pestaña del encargo';
  if (call.name.startsWith('web_')) return 'Navegador · Operación sobre una página web';
  if (call.name.startsWith('cua_')) return 'Escritorio de Windows · Control de la aplicación';
  if (call.channel === 'cloud' || call.name === 'mcp_call' || call.name.startsWith('mcp_')) {
    return 'Conector · Operación del servicio';
  }
  if (call.name === 'fs_read') return 'Herramienta nativa · Lectura de un archivo local';
  return null;
}

function ToolCallStep({ call, verbose }: { call: AgentToolCall; verbose?: boolean }) {
  if ((call.name === 'memory_remember' || call.name === 'procedure_learn') && memoryWriteItem(call)) {
    return <MemoryChangeStep call={call} />;
  }
  if (call.name === 'subagent_run' || call.name === 'agent_delegate') return <SubagentTrace call={call} />;
  if (call.name === 'shell_run') return <TerminalStep call={call} verbose={verbose} />;
  if (fileChange(call.name, call.params)) {
    return <FileChangeStep call={call} status={CALL_STATUS_LABEL[call.status] ?? call.status} className={TASK_ROW} />;
  }
  const detail = call.result || null;
  const route = toolRoute(call);
  const params = Object.keys(call.params).length > 0 ? JSON.stringify(call.params, null, 2) : null;
  const failed = unrecovered(call, call.status === 'failed');
  const denied = call.status === 'denied';
  const expandable = !denied && (route || params || detail);
  const live = call.status === 'running';
  const Icon = live ? Loader2 : denied ? Ban : toolIcon(call.name);
  const arg = call.name === 'skills_read' ? skillName(call) : keyArgument(call.params);
  const row = (
    <>
      <Icon size={14} className={`shrink-0 ${live ? 'animate-spin text-[var(--text-secondary)]' : 'text-[var(--text-muted)]'}`} aria-hidden="true" />
      <span title={arg ?? undefined} className={`min-w-0 truncate transition-colors ${failed ? 'text-[var(--accent-red)]' : denied ? 'text-[var(--text-muted)]' : 'group-hover:text-[var(--text-primary)]'}`}>
        {methodLabel(call.name)}
        {arg && <span className="ml-1.5 font-mono text-sm text-[var(--text-muted)]">{arg}</span>}
      </span>
      {call.gated && <ShieldCheck size={12} className="shrink-0 text-[var(--text-muted)]" aria-label="Acción sensible" />}
      <span className={call.status === 'done' || call.status === 'failed' ? 'sr-only' : 'shrink-0 text-sm text-[var(--text-muted)]'}>
        {stepStatus(call)}
      </span>
      {live && <Elapsed since={call.started_at} />}
      {expandable && <ChevronRight size={14} className="shrink-0 text-[var(--text-muted)] transition-transform duration-200 group-open:rotate-90" aria-hidden="true" />}
    </>
  );
  if (!expandable) return <div className={`group ${TASK_ROW}`}>{row}</div>;
  return (
    <details className="group" open={verbose || undefined}>
      <summary className={`agent-tool-row ${TASK_ROW} cursor-pointer list-none`}>{row}</summary>
      <div className={`${TASK_BODY} mb-1.5 mt-1 space-y-2`}>
        {route && <p className="text-sm text-[var(--text-muted)]">{route}</p>}
        {params && <ToolCode label="Entrada">{params}</ToolCode>}
        {detail && (call.status === 'done' && (call.name === 'skills_list' || call.name === 'skills_read')
          ? <SkillOutput method={call.name} result={detail} />
          : failed ? <ToolCode label="Error" tone="error">{errorText(detail)}</ToolCode>
            : <ToolCode label="Salida">{prettyJson(detail)}</ToolCode>)}
      </div>
    </details>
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

export type TimelineTurn =
  | { key: number; role: 'user'; message: AgentMessage }
  | { key: number; role: 'assistant'; messages: AgentMessage[]; startedAt?: number; closedAt?: number };

const STOP_NOTICE = '⏹ Turno detenido por el usuario. Una herramienta ya iniciada puede seguir ejecutándose; comprueba su resultado antes de repetirla.';

function closeBeforeCorrection(previous: TimelineTurn | undefined, timestamp: number) {
  if (previous?.role !== 'assistant') return;
  const last = previous.messages[previous.messages.length - 1];
  if (last.tool_calls?.length && !last.outcome && !last.tool_calls.some(call => call.name === 'ask_user')) {
    previous.closedAt = timestamp;
  }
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

export function groupTurns(messages: AgentMessage[]): TimelineTurn[] {
  const turns: TimelineTurn[] = [];
  let startedAt: number | undefined;
  messages.forEach((message, index) => {
    if (message.role === 'tool_result') return;
    if (message.role === 'user') {
      closeBeforeCorrection(turns[turns.length - 1], message.ts);
      startedAt = message.ts;
      turns.push({ key: index, role: 'user', message });
      return;
    }
    if (message.notice && message.content.startsWith(STOP_NOTICE)) {
      const content = message.content.slice(STOP_NOTICE.length).trimStart();
      if (!content && !message.outcome) return;
      message = { ...message, content };
    }
    const last = turns[turns.length - 1];
    if (last?.role === 'assistant' && !message.notice && !last.messages[0].notice
      && !last.messages[last.messages.length - 1].tool_calls?.some((call) => call.name === 'ask_user')) last.messages.push(message);
    else turns.push({ key: index, role: 'assistant', messages: [message], startedAt });
  });
  return turns;
}

function parseArtifactId(result?: string | null): string | null {
  if (!result) return null;
  try {
    const data: unknown = JSON.parse(result);
    if (data && typeof data === 'object' && 'artifact' in data && data.artifact && typeof data.artifact === 'object'
      && 'id' in data.artifact && typeof data.artifact.id === 'string') return data.artifact.id;
  } catch {
    return null;
  }
  return null;
}

const artifactIds = new WeakMap<AgentToolCall, string | null>();

function resultArtifactId(call: AgentToolCall): string | null {
  let id = artifactIds.get(call);
  if (id === undefined) {
    id = parseArtifactId(call.result);
    artifactIds.set(call, id);
  }
  return id;
}

export function placeArtifacts(turns: TimelineTurn[], artifacts: AgentArtifact[], showUnlinked = true): Map<number, AgentArtifact[]> {
  const latest = new Map<string, AgentArtifact>();
  for (const artifact of artifacts) {
    if (artifact.files.length === 0) continue;
    const signature = artifact.files.map((file) => file.sha256).join(',');
    latest.delete(signature);
    latest.set(signature, artifact);
  }
  const owner = new Map<string, number>();
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue;
    for (const call of turn.messages.flatMap((message) => message.tool_calls ?? [])) {
      const id = resultArtifactId(call);
      if (id) owner.set(id, turn.key);
    }
  }
  const fallback = [...turns].reverse().find((turn) => turn.role === 'assistant')?.key ?? -1;
  const placed = new Map<number, AgentArtifact[]>();
  for (const artifact of latest.values()) {
    if (!showUnlinked && !owner.has(artifact.id)) continue;
    const key = owner.get(artifact.id) ?? fallback;
    placed.set(key, [...(placed.get(key) ?? []), artifact]);
  }
  return placed;
}

type AssistantTimelineTurn = Extract<TimelineTurn, { role: 'assistant' }>;

function callOwners(assistants: AssistantTimelineTurn[]): Map<string, AssistantTimelineTurn[]> {
  const owners = new Map<string, AssistantTimelineTurn[]>();
  for (const turn of assistants) {
    for (const call of turn.messages.flatMap((message) => message.tool_calls ?? [])) {
      const list = owners.get(call.id) ?? [];
      if (!list.includes(turn)) owners.set(call.id, [...list, turn]);
    }
  }
  return owners;
}

function startedBy(candidates: AssistantTimelineTurn[], at: number): AssistantTimelineTurn | undefined {
  return [...candidates].reverse().find((turn) => (turn.messages[0].ts ?? 0) <= at);
}

function panelTurn(candidates: AssistantTimelineTurn[] | undefined, fallback: AssistantTimelineTurn[], at: number): AssistantTimelineTurn | undefined {
  if (!candidates) return startedBy(fallback, at);
  if (candidates.length === 1) return candidates[0];
  return startedBy(candidates, at) ?? candidates[0];
}

export function placePanels(turns: TimelineTurn[], panels: AgentPanel[], showUnlinked = true): Map<number, AgentPanel[]> {
  const assistants = turns.filter((turn) => turn.role === 'assistant');
  const owners = callOwners(assistants);
  const placed = new Map<number, AgentPanel[]>();
  for (const panel of panels) {
    const turn = panelTurn(owners.get(panel.call_id), showUnlinked ? assistants : [], panel.created_at);
    if (!turn) continue;
    placed.set(turn.key, [...(placed.get(turn.key) ?? []), panel]);
  }
  return placed;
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
  messages.forEach((message, index) => {
    if (!compact && message.reasoning) {
      entries.push({ kind: 'reasoning', key: `reasoning-${index}`, text: message.reasoning, ms: message.reasoning_ms,
        streaming: !!message.partial && !message.content && !message.tool_calls?.length });
    }
    if (!compact && message.content?.trim() && message !== answer) entries.push({ kind: 'note', key: `note-${index}`, text: message.content });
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
      for (const panel of panels.filter((item) => item.call_id === call.id)) {
        entries.push({ kind: 'panel', key: `panel-${panel.id}`, panel });
      }
    }
  });
  for (const panel of panels.filter((item) => !entries.some((entry) => entry.kind === 'panel' && entry.panel.id === item.id))) {
    entries.push({ kind: 'panel', key: `panel-${panel.id}`, panel });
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
  const activitySteps = steps.filter(entry => {
    if (entry.kind === 'reasoning') return !hideReasoning || entry.streaming;
    if (entry.kind !== 'call' || view === 'verbose' || entry.call.name !== 'living_ui_render') return true;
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
      {steps.map(entry => entry.kind === 'call' && entry.call.name === 'living_ui_render' && entry.call.status === 'failed'
        && <p key={entry.key} role="alert">No se pudo crear la tarjeta. {errorText(entry.call.result ?? '')}</p>)}
      {steps.some(entry => entry.kind === 'call' && entry.call.name === 'living_ui_render'
        && ['running', 'queued'].includes(entry.call.status) && !cards.some(panel => panel.call_id === entry.call.id))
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

function routineApprovalFacts({ method, params }: AgentApproval) {
  if (method !== 'task_schedule' || params.action !== 'create') return [];
  const trigger = params.trigger as { type?: unknown; path?: unknown; pattern?: unknown } | undefined;
  const zone = typeof params.timezone === 'string' ? params.timezone : 'America/Lima';
  return [
    typeof params.content === 'string' && `Encargo · ${params.content}`,
    typeof params.condition === 'string' && `Solo si · ${params.condition}`,
    typeof params.agent === 'string' && `Agente · ${params.agent}`,
    typeof params.due_at === 'string' && `Inicio · ${params.due_at}`,
    typeof params.every_minutes === 'number' && `Intervalo · ${params.every_minutes} min`,
    typeof params.cron === 'string' && `Cron · ${params.cron} · ${zone}`,
    typeof params.at_local_time === 'string' && `Hora · ${params.at_local_time} · ${zone}`,
    trigger?.type === 'webhook' && typeof trigger.path === 'string' && `Webhook local firmado con HMAC · ${trigger.path}`,
    trigger?.type === 'file_changed' && typeof trigger.path === 'string' && `Carpeta · ${trigger.path}`,
    typeof trigger?.pattern === 'string' && `Archivos · ${trigger.pattern}`,
  ];
}

function credentialApprovalFacts({ method, params }: AgentApproval) {
  if (method === 'http_request') return [typeof params.method === 'string' && `Método: ${params.method}`];
  if (method !== 'lease_issue') return [];
  return [
    typeof params.secret_name === 'string' && `Secreto: ${params.secret_name}`,
    typeof params.host === 'string' && `Host: ${params.host}`,
    typeof params.scope === 'string' && `Alcance: ${params.scope}`,
    typeof params.ttl_minutes === 'number' && `Caducidad: ${params.ttl_minutes} min`,
  ];
}

function approvalChannelForRules(approval: AgentApproval) {
  return approval.method === 'lease_issue' ? null : approval.channel ?? null;
}

function approvalHint(approval: AgentApproval, appGrant: string | null) {
  if (approval.method === 'lease_issue') return 'Antares recordará este secreto y host';
  return appGrant ? 'Solo esta acción · o siempre en esta app' : 'Solo esta acción';
}

function approvalActionLabel(approval: AgentApproval) {
  if (approval.method === 'fs_write' || approval.method === 'fs_edit') return approvalCopy[approval.method];
  const { params, context } = approval;
  const label = Object.prototype.hasOwnProperty.call(METHOD_LABELS, approval.method) ? METHOD_LABELS[approval.method] : undefined;
  const filename = typeof params.filename === 'string' && params.filename ? params.filename : params.name;
  const mcpServer = typeof context?.account === 'string' && context.account.startsWith('MCP: ') ? context.account.slice(5) : null;
  return approval.method === 'drafts_save' && typeof filename === 'string'
    ? `Guardar ${filename}`
    : label ?? (mcpServer && typeof context?.tool === 'string' ? `Usar ${context.tool} en ${mcpServer}`
      : methodLabel(approval.method) !== approval.method ? methodLabel(approval.method) : undefined);
}

function approvalFacts(approval: AgentApproval, fileWrite: boolean, hasDraft: boolean) {
  const { params, context } = approval;
  return [
    ...credentialApprovalFacts(approval),
    ...routineApprovalFacts(approval),
    typeof params.id === 'string' && `Elemento: ${params.id}`,
    typeof params.name === 'string' && `Nombre: ${params.name}`,
    typeof context?.filename === 'string' && `PDF: ${context.filename}`,
    typeof params.printer_name === 'string' && `Impresora: ${params.printer_name}`,
    typeof params.copies === 'number' && `Copias: ${params.copies} · Páginas: ${String(params.pages || 'Todas')}`,
    typeof params.filename === 'string' && `Nombre de salida: ${params.filename}`,
    typeof params.draft === 'string' && `Borrador: ${params.draft}`,
    approval.method === 'gdrive_upload' && typeof params.replace_file_id === 'string' && `Archivo que se reemplaza: ${params.replace_file_id}`,
    approval.method === 'onedrive_upload' && typeof params.replace_item_id === 'string' && `Archivo que se reemplaza: ${params.replace_item_id}`,
    typeof params.destination_folder === 'string' && `Destino: ${params.destination_folder}`,
    typeof params.folder_id === 'string' && `Carpeta remota: ${params.folder_id}`,
    typeof params.spreadsheet_id === 'string' && `Hoja de cálculo: ${params.spreadsheet_id}`,
    typeof params.item_id === 'string' && `Elemento remoto: ${params.item_id}`,
    typeof params.worksheet === 'string' && `Pestaña: ${params.worksheet}`,
    typeof params.range === 'string' && `Rango: ${params.range}`,
    typeof params.description === 'string' && `Descripción: ${params.description.slice(0, 300)}`,
    typeof params.url === 'string' && `Página: ${params.url}`,
    typeof params.cwd === 'string' && `Carpeta: ${params.cwd}`,
    (!fileWrite || !approval.resources?.length) && typeof params.path === 'string' && `Ruta: ${params.path}`,
    typeof params.target === 'string' && `Abrir: ${params.target}${typeof params.args === 'string' ? ` ${params.args}` : ''}`,
    typeof params.title === 'string' && `Ventana: ${params.title}`,
    typeof params.keys === 'string' && `Teclas: ${params.keys}`,
    typeof params.text === 'string' && `Texto: ${params.text.slice(0, 200)}`,
    typeof params.x === 'number' && typeof params.y === 'number' && `Punto: (${params.x}, ${params.y})`,
    typeof params.ref === 'string' && `Elemento de la página: ${params.ref}`,
    typeof context?.page_url === 'string' && context.page_url !== params.url && `Página actual: ${context.page_url}`,
    !hasDraft && context?.account && `Cuenta: ${context.account}`,
    context?.sheet_id && `Hoja: ${context.sheet_id}`,
    context?.computer?.app && `Aplicación: ${context.computer.app}`,
    context?.computer?.window && `Ventana: ${context.computer.window}`,
    context?.computer?.element && `Elemento: ${context.computer.element}`,
    context?.subagent && `Solicitada por el subagente: ${context.subagent}${context.subagent_role === 'worker' ? ' (worker)' : ''}`,
    ...(approval.resources ?? []).map((resource) => `Archivo: ${resource.path}`),
  ].filter((fact): fact is string => !!fact);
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
  const { params, context } = approval;
  const sendingMail = approval.method === 'mail_send';
  const sending = sendingMail || approval.method === 'slack_post';
  const grouped = !!approval.batch?.length;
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
  const shell = approval.method === 'shell_run' || approval.method === 'shell_job_start';
  const draft = sendingMail ? context?.mail_draft : undefined;
  const [remember, setRemember] = useState(false);
  const alwaysDomain = !approval.manual_only && approval.method.startsWith('web_') && context?.policy_blocked === false
    && typeof context?.domain === 'string' && context.domain ? context.domain : null;
  const appGrant = !approval.manual_only && typeof context?.computer?.app === 'string' ? context.computer.app : null;
  const action = approvalActionLabel(approval);
  const ruleChannel = approvalChannelForRules(approval);
  const channel = channelLabel(approval.channel);
  const fileWrite = ruleChannel === 'files' && (approval.method === 'fs_write' || approval.method === 'fs_edit');
  const facts = approvalFacts(approval, fileWrite, !!draft);
  const Icon = shell ? Terminal
    : Object.prototype.hasOwnProperty.call(TOOL_ICONS, approval.method) ? TOOL_ICONS[approval.method] : ShieldCheck;
  const ruleButtons = !sending && !grouped && !!(onRule && ruleChannel && channel);
  const writeDiff = context?.write_diff;
  const change = ['fs_write', 'skill_create'].includes(approval.method) && writeDiff && !writeDiff.unchanged
    ? parseUnifiedDiff(writeDiff)
    : fileChange(approval.method, params);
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
          {sending && (!sendingMail || draft) && (
            <form ref={form} onSubmit={event => event.preventDefault()}>
              <MessageFields approval={approval} />
            </form>
          )}
          {grouped && <FileSelection approval={approval} selected={selected} setSelected={setSelected} />}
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
          <input className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-sm"
            aria-label="Qué hacer en su lugar" placeholder={approvalCopy.alternative}
            value={reason} disabled={busy} maxLength={1000} onChange={event => setReason(event.target.value)} />
          {approval.temporary_scope && !approval.manual_only && !approval.security_review && !grouped && !sending && (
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
                {!approval.manual_only && ruleChannel !== 'terminal' && ruleChannel !== 'other' && ruleChannel !== 'mensajes' && (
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
              <span className="px-1 text-xs leading-relaxed">{approvalHint(approval, appGrant)}</span>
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
              {shell ? 'Revisar comando' : sending ? 'Enviar' : grouped ? 'Revisar selección' : fileWrite ? 'Revisar cambios' : 'Revisar y confirmar'}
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
