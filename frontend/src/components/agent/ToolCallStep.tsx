import { useEffect, useRef, useState } from 'react';
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  Ban,
  BookOpen,
  Camera,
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
  Upload,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { AgentToolCall } from '../../api/agentApi';
import { FileChangeStep } from './FileDiff';
import { fileChange } from './diffLines';
import CopyButton from './CopyButton';
import SubagentTrace from './SubagentTrace';
import { mcpServer, methodLabel } from './methodLabels';
import { ToolCode, SkillOutput, errorText, prettyJson } from './ToolOutput';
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

export const TOOL_ICONS: Readonly<Record<string, LucideIcon>> = {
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

export function skillName(call: AgentToolCall): string | null {
  const fallback = typeof call.params.skill_id === 'string' ? call.params.skill_id : null;
  try {
    const data: unknown = call.result ? JSON.parse(call.result) : null;
    if (data && typeof data === 'object' && 'name' in data && typeof data.name === 'string' && data.name)
      return data.name;
  } catch {
    return fallback;
  }
  return fallback;
}

export const toolIcon = (name: string): LucideIcon => TOOL_ICONS[name] ?? (mcpServer(name) ? Plug : Wrench);

const KEY_PARAMS = ['path', 'url', 'query', 'target', 'title', 'keys', 'text', 'name', 'skill_id', 'id'];

function keyArgument(params: Record<string, unknown>): string | null {
  for (const key of KEY_PARAMS) {
    const value = params[key];
    if (typeof value === 'string' && value.trim()) return value.replace(/\s+/g, ' ').trim();
  }
  return null;
}

export const TASK_ROW =
  'flex min-h-6 max-w-full items-center gap-2 py-0.5 text-base leading-relaxed text-[var(--text-secondary)]';
export const TASK_BODY = 'ml-[6.5px] border-l border-[var(--border-subtle)] pl-[15px]';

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
    const data = JSON.parse(result) as {
      exit_code?: unknown;
      stdout?: unknown;
      stderr?: unknown;
      error?: unknown;
      duration_s?: unknown;
    };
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
  return (
    <span
      className="shrink-0 text-sm tabular-nums text-[var(--text-muted)]"
      aria-label={`En curso desde hace ${seconds} s`}
    >
      {seconds} s
    </span>
  );
}

function unrecovered(call: AgentToolCall, failed: boolean) {
  return !call.recovered && failed;
}

function stepStatus(call: AgentToolCall) {
  return call.recovered ? null : (CALL_STATUS_LABEL[call.status] ?? call.status);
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
        onClick={() => {
          if (!open) followOutputRef.current = true;
          setOpen(!open);
        }}
        className={`agent-tool-row group ${TASK_ROW} w-full text-left`}
      >
        {live ? (
          <Loader2 size={14} className="shrink-0 animate-spin text-[var(--text-secondary)]" aria-hidden="true" />
        ) : (
          <Terminal
            size={14}
            className={`shrink-0 ${failed ? 'text-[var(--accent-red)]' : 'text-[var(--text-muted)]'}`}
            aria-hidden="true"
          />
        )}
        <span
          title={command}
          className={`min-w-0 truncate transition-colors ${failed ? 'text-[var(--accent-red)]' : 'group-hover:text-[var(--text-primary)]'}`}
        >
          {TERMINAL_VERB[call.status] ? `${TERMINAL_VERB[call.status]} ` : ''}
          <span className="font-mono text-sm">{command}</span>
        </span>
        {call.gated && (
          <ShieldCheck size={12} className="shrink-0 text-[var(--text-muted)]" aria-label="Acción sensible" />
        )}
        {!TERMINAL_VERB[call.status] && (
          <span className="shrink-0 text-sm text-[var(--text-muted)]">
            {CALL_STATUS_LABEL[call.status] ?? call.status}
          </span>
        )}
        {exitFailed && <span className="shrink-0 text-sm text-[var(--accent-red)]">código {output?.exit}</span>}
        {output?.duration != null && !live && (
          <span className="shrink-0 text-sm tabular-nums text-[var(--text-muted)]">{output.duration} s</span>
        )}
        {live && <Elapsed since={call.started_at} />}
        <ChevronRight
          size={14}
          className={`shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
          aria-hidden="true"
        />
      </button>
      <div
        className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}
      >
        <div className="agent-subagent-body overflow-hidden" inert={!open} aria-hidden={!open}>
          {mounted && (
            <div className={`${TASK_BODY} group/term mb-1.5 mt-1`}>
              <div className="agent-terminal overflow-hidden rounded-lg">
                <div className="flex min-h-7 items-center gap-2 px-3 text-xs text-[var(--text-muted)]">
                  <Terminal size={12} className="shrink-0" aria-hidden="true" />
                  <span className="shrink-0 font-medium">Terminal</span>
                  {typeof call.params.cwd === 'string' && (
                    <span className="min-w-0 truncate font-mono" title={call.params.cwd}>
                      {call.params.cwd}
                    </span>
                  )}
                  <span className="ml-auto flex shrink-0 items-center gap-1.5">
                    {live ? (
                      <span className="agent-shimmer">en curso</span>
                    ) : (
                      output?.exit != null && (
                        <span className={`agent-terminal-exit ${exitColor(call, exitFailed)}`}>
                          salida {output.exit}
                        </span>
                      )
                    )}
                    {!live && output?.text && (
                      <CopyButton text={output.text} label="Copiar salida" className="group-hover/term:opacity-100" />
                    )}
                  </span>
                </div>
                <div
                  ref={logRef}
                  role="log"
                  aria-label={`Salida de ${command}`}
                  aria-busy={live}
                  data-live={live || undefined}
                  onScroll={(event) => {
                    const log = event.currentTarget;
                    followOutputRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
                  }}
                  className="max-h-72 overflow-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-[var(--text-secondary)]"
                >
                  <div className="whitespace-pre-wrap break-all text-[var(--text-primary)]">
                    <span className="select-none text-[var(--accent-green)]">$ </span>
                    {command}
                  </div>
                  {lines.map((line, i) => (
                    <div
                      key={i}
                      className={`agent-terminal-line whitespace-pre-wrap break-all ${unrecovered(call, !!output && i >= output.errorFrom) ? 'text-[var(--accent-red)]' : ''}`}
                    >
                      {line || ' '}
                    </div>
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

const MEMORY_WRITE_KIND: Record<string, string> = {
  preference: 'Preferencia',
  fact: 'Hecho',
  journal: 'Diario',
  procedure: 'Procedimiento',
};

function memoryWriteItem(call: AgentToolCall): { kind: string; title: string; essential: boolean } | null {
  if (call.status !== 'done' || !call.result) return null;
  try {
    const parsed = JSON.parse(call.result) as {
      remembered?: { kind?: string; title?: string; essential?: boolean };
      learned?: { kind?: string; title?: string };
    };
    const item = parsed.remembered ?? parsed.learned;
    if (!item || typeof item.title !== 'string' || !item.title) return null;
    const kind =
      typeof item.kind === 'string' && MEMORY_WRITE_KIND[item.kind]
        ? item.kind
        : call.name === 'procedure_learn'
          ? 'procedure'
          : 'fact';
    return {
      kind,
      title: item.title,
      essential: (parsed.remembered as { essential?: boolean } | undefined)?.essential === true,
    };
  } catch {
    return null;
  }
}

function MemoryChangeStep({
  call,
  item,
}: {
  call: AgentToolCall;
  item: NonNullable<ReturnType<typeof memoryWriteItem>>;
}) {
  const verb = call.name === 'procedure_learn' ? 'Procedimiento aprendido' : 'Recuerdo guardado';
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1.5 text-sm"
      aria-label={`${verb}: ${item.title}`}
    >
      <BookOpen size={14} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
      <span className="shrink-0 text-[var(--text-muted)]">{verb}</span>
      <span className="shrink-0 text-[var(--text-muted)]">·</span>
      <span className="shrink-0 text-[var(--text-secondary)]">{MEMORY_WRITE_KIND[item.kind]}</span>
      {item.essential && (
        <span className="shrink-0 rounded-sm bg-[var(--bg-input)] px-1 text-2xs uppercase tracking-eyebrow text-[var(--text-secondary)] font-semibold">
          Fijado
        </span>
      )}
      <span className="min-w-0 truncate font-medium text-[var(--text-primary)]" title={item.title}>
        {item.title}
      </span>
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

export function ToolCallStep({ call, verbose }: { call: AgentToolCall; verbose?: boolean }) {
  if (call.name === 'memory_remember' || call.name === 'procedure_learn') {
    const item = memoryWriteItem(call);
    if (item) return <MemoryChangeStep call={call} item={item} />;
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
      <Icon
        size={14}
        className={`shrink-0 ${live ? 'animate-spin text-[var(--text-secondary)]' : 'text-[var(--text-muted)]'}`}
        aria-hidden="true"
      />
      <span
        title={arg ?? undefined}
        className={`min-w-0 truncate transition-colors ${failed ? 'text-[var(--accent-red)]' : denied ? 'text-[var(--text-muted)]' : 'group-hover:text-[var(--text-primary)]'}`}
      >
        {methodLabel(call.name)}
        {arg && <span className="ml-1.5 font-mono text-sm text-[var(--text-muted)]">{arg}</span>}
      </span>
      {call.gated && (
        <ShieldCheck size={12} className="shrink-0 text-[var(--text-muted)]" aria-label="Acción sensible" />
      )}
      <span
        className={
          call.status === 'done' || call.status === 'failed' ? 'sr-only' : 'shrink-0 text-sm text-[var(--text-muted)]'
        }
      >
        {stepStatus(call)}
      </span>
      {live && <Elapsed since={call.started_at} />}
      {expandable && (
        <ChevronRight
          size={14}
          className="shrink-0 text-[var(--text-muted)] transition-transform duration-200 group-open:rotate-90"
          aria-hidden="true"
        />
      )}
    </>
  );
  if (!expandable) return <div className={`group ${TASK_ROW}`}>{row}</div>;
  return (
    <details className="group" open={verbose || undefined}>
      <summary className={`agent-tool-row ${TASK_ROW} cursor-pointer list-none`}>{row}</summary>
      <div className={`${TASK_BODY} mb-1.5 mt-1 space-y-2`}>
        {route && <p className="text-sm text-[var(--text-muted)]">{route}</p>}
        {params && <ToolCode label="Entrada">{params}</ToolCode>}
        {detail &&
          (call.status === 'done' && (call.name === 'skills_list' || call.name === 'skills_read') ? (
            <SkillOutput method={call.name} result={detail} />
          ) : failed ? (
            <ToolCode label="Error" tone="error">
              {errorText(detail)}
            </ToolCode>
          ) : (
            <ToolCode label="Salida">{prettyJson(detail)}</ToolCode>
          ))}
      </div>
    </details>
  );
}
