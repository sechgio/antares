import { TurnTabs } from './TurnTabs';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  House,
  Loader2,
  MessagesSquare,
  Moon,
  Plug,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { agentApi, type AgentProfile, type AgentSession, type AgentTask } from '../../api/agentApi';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import { BotAvatar } from './AgentAvatar';
import AgentBotConnectors from './AgentBotConnectors';
import FieldReportRoutine from './FieldReportRoutine';
import { PortableWorkflowRoutine } from './PortableWorkflowTemplate';
import { botActivityAge } from './AgentSidebarRows';

type Tab = 'home' | 'chats' | 'connectors';

const ICON_BUTTON =
  'flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]';
const ROW =
  'flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-[var(--bg-input)]';
const NOTE = 'px-2 py-1 text-sm leading-relaxed text-[var(--text-muted)]';
const CLOSED_LIMIT = 5;

const isAutomation = (task: AgentTask) => task.interval_ms > 0 || Boolean(task.calendar) || Boolean(task.trigger);
const isClosed = (task: AgentTask) => task.status === 'delivered' || task.status === 'cancelled';
const taskSession = (task: AgentTask) => task.target_session_id || task.session_id;
const taskTitle = (task: AgentTask) =>
  task.procedure_trial?.title || task.content.replace(/\s+/g, ' ').trim() || 'Encargo';

export function partitionBotTasks(tasks: AgentTask[], sessionIds: ReadonlySet<string>) {
  const own = tasks.filter((task) => task.kind !== 'queue' && sessionIds.has(taskSession(task)));
  const recent = (task: AgentTask) => task.updated_at ?? task.created_at;
  return {
    open: own.filter((task) => !isAutomation(task) && !isClosed(task)).sort((a, b) => a.due_at - b.due_at),
    closed: own
      .filter((task) => !isAutomation(task) && isClosed(task))
      .sort((a, b) => recent(b) - recent(a))
      .slice(0, CLOSED_LIMIT),
    automations: own.filter((task) => isAutomation(task) && !isClosed(task)),
  };
}

function TaskIcon({ task }: { task: AgentTask }) {
  const glyph = 'size-3.5 shrink-0';
  switch (task.status) {
    case 'delivering':
      return <Loader2 aria-hidden="true" className={`${glyph} animate-spin text-[var(--accent-orange)]`} />;
    case 'needs_input':
    case 'to_verify':
    case 'blocked':
    case 'uncertain':
      return <CircleAlert aria-hidden="true" className={`${glyph} text-[var(--accent-yellow)]`} />;
    case 'delivered':
      return <CircleCheck aria-hidden="true" className={`${glyph} text-[var(--accent-green)]`} />;
    case 'cancelled':
      return <CircleX aria-hidden="true" className={`${glyph} text-[var(--text-muted)]`} />;
    default:
      return <CircleDashed aria-hidden="true" className={`${glyph} text-[var(--text-muted)]`} />;
  }
}

function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const bodyId = useId();
  return (
    <section aria-label={title} className="flex flex-col gap-0.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
        className="flex h-7 items-center gap-1 rounded-md px-1 text-left text-sm font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)]"
      >
        <ChevronDown size={12} aria-hidden="true" className={`transition-transform ${open ? '' : '-rotate-90'}`} />
        {title}
      </button>
      <div id={bodyId} hidden={!open} className="flex flex-col">
        {children}
      </div>
    </section>
  );
}

function TaskRow({ task, now, onOpen }: { task: AgentTask; now: number; onOpen: () => void }) {
  const title = taskTitle(task);
  const at = task.last_run_at ?? task.updated_at ?? task.created_at;
  return (
    <button type="button" className={ROW} title={title} onClick={onOpen}>
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        <TaskIcon task={task} />
      </span>
      <span
        className={`min-w-0 flex-1 truncate text-base leading-relaxed ${isClosed(task) ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]'}`}
      >
        {title}
      </span>
      <span className="shrink-0 text-xs tabular-nums text-[var(--text-muted)]">{botActivityAge(at, now)}</span>
    </button>
  );
}

export function ConversationTurnPanel({ turn, memory, modal, onClose }: {
  memory: ReactNode;
  turn: Parameters<typeof TurnTabs>[0]; modal: boolean; onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useFocusTrap(panel, modal, close);
  return <aside ref={panel} role={modal ? 'dialog' : undefined} aria-modal={modal || undefined}
    aria-label="Detalles de la conversación"
    className="agent-bot-panel w-[300px] shrink-0 overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 max-lg:absolute max-lg:inset-0 max-lg:z-30 max-lg:w-full"
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <button type="button" ref={close} onClick={onClose} aria-label="Cerrar panel del agente" className={ICON_BUTTON}>
      <X size={14} />
    </button>
    <div className="my-3">{memory}</div>
    <TurnTabs key={turn.sessionId} {...turn} />
  </aside>;
}

export default function AgentBotPanel({
  turn,
  memory,
  profile,
  chats,
  sessionId,
  workspace = null,
  now,
  onSelect,
  onNewChat,
  onClose,
  modal = false,
  onSettings,
  onOpenComplementos,
  onProfileSaved,
}: {
  turn?: Parameters<typeof TurnTabs>[0];
  memory?: ReactNode;
  profile: AgentProfile;
  chats: AgentSession[];
  sessionId: string;
  workspace?: string | null;
  now: number;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onClose?: () => void;
  modal?: boolean;
  onSettings: () => void;
  onOpenComplementos?: (id?: string) => void;
  onProfileSaved?: (profile: AgentProfile) => void;
}) {
  const [tab, setTab] = useState<Tab>('home');
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const tabsId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useFocusTrap(panelRef, modal, closeRef);
  const chatIds = chats.map((chat) => chat.id).join(',');
  const lastUpdate = chats[0]?.updated_at ?? 0;
  useEffect(() => {
    let cancelled = false;
    agentApi
      .agentTasksList()
      .then((res) => {
        if (cancelled) return;
        setTasks(res.tasks);
        setLoadFailed(false);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [profile.id, chatIds, lastUpdate, attempt]);

  const { open, closed, automations } = partitionBotTasks(tasks, new Set(chatIds ? chatIds.split(',') : []));
  const reply = chats.find((chat) => chat.last_reply && !chat.incognito)?.last_reply;
  const textQuery = query.trim().toLocaleLowerCase('es');
  const visibleChats = textQuery
    ? chats.filter((chat) => `${chat.title} ${chat.last_reply?.text ?? ''}`.toLocaleLowerCase('es').includes(textQuery))
    : chats;
  const tabs: { id: Tab; label: string; icon: ReactNode }[] = [
    { id: 'home', label: 'Inicio', icon: <House size={14} aria-hidden="true" /> },
    { id: 'chats', label: 'Chats', icon: <MessagesSquare size={14} aria-hidden="true" /> },
    ...(onOpenComplementos && onProfileSaved
      ? [{ id: 'connectors' as const, label: 'Conectores', icon: <Plug size={14} aria-hidden="true" /> }]
      : []),
  ];

  return (
    <aside
      ref={panelRef}
      role={modal ? 'dialog' : undefined}
      aria-modal={modal || undefined}
      aria-label={`Panel de ${profile.name}`}
      className="agent-bot-panel flex w-[300px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] max-lg:absolute max-lg:inset-0 max-lg:z-30 max-lg:w-full"
      onKeyDown={(event) => { if (modal && event.key === 'Escape') { event.stopPropagation(); onClose?.(); } }}
    >
      <div className="flex shrink-0 items-center gap-1 px-2 pb-1 pt-2">
        <div role="tablist" aria-label="Secciones del agente" className="flex min-w-0 items-center gap-1">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`${tabsId}-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls={`${tabsId}-${item.id}-panel`}
              onClick={() => setTab(item.id)}
              className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-base transition-colors ${
                tab === item.id
                  ? 'bg-[var(--bg-input)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
        {modal && onClose && <button ref={closeRef} type="button" aria-label="Cerrar panel del agente"
          onClick={onClose} className={`${ICON_BUTTON} ml-auto !size-10`}><X size={18} /></button>}
      </div>

      {tab === 'home' ? (
        <div
          role="tabpanel"
          id={`${tabsId}-home-panel`}
          aria-labelledby={`${tabsId}-home`}
          className="custom-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pb-3 pt-2"
        >
          <div className="flex items-center gap-2.5 px-1">
            <BotAvatar seed={profile.id} mascot={profile.mascot} name={profile.name} color={profile.color} size={36} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-semibold leading-relaxed text-[var(--text-primary)]">
                {profile.name}
              </p>
              <p className="truncate text-sm leading-snug text-[var(--text-secondary)]">
                {reply?.text.replace(/\s+/g, ' ') || profile.description || 'Agente personalizado'}
              </p>
            </div>
            <WithHoverTooltip label="Ajustes del agente">
              <button type="button" aria-label="Ajustes del agente" className={ICON_BUTTON} onClick={onSettings}>
                <Settings size={14} />
              </button>
            </WithHoverTooltip>
          </div>
          {memory}
          {turn && <TurnTabs key={turn.sessionId} {...turn} />}
          {loadFailed && (
            <p role="alert" className={NOTE}>
              No se pudieron actualizar los encargos.{' '}
              <button type="button" className="underline" onClick={() => setAttempt((count) => count + 1)}>Reintentar</button>
            </p>
          )}
          {open.length > 0 && (
            <PanelSection title="En curso">
              {open.map((task) => (
                <TaskRow key={task.id} task={task} now={now} onOpen={() => onSelect(taskSession(task))} />
              ))}
            </PanelSection>
          )}
          {closed.length > 0 && (
            <PanelSection title="Cerrados">
              {closed.map((task) => (
                <TaskRow key={task.id} task={task} now={now} onOpen={() => onSelect(taskSession(task))} />
              ))}
            </PanelSection>
          )}
          <PanelSection title="Automatizaciones">
            {profile.routine_template === 'field_report' && (
              sessionId
                ? <FieldReportRoutine key={sessionId} sessionId={sessionId} workspace={workspace} />
                : <p className={NOTE}>Abre un chat para elegir la carpeta y ensayar la revisión de informes.</p>
            )}
            {profile.workflow_template && (
              <PortableWorkflowRoutine key={`${profile.id}:${sessionId}`} profile={profile} sessionId={sessionId} />
            )}
            {automations.map((task) => (
              <button
                key={task.id}
                type="button"
                className={ROW}
                title={taskTitle(task)}
                onClick={() => onSelect(taskSession(task))}
              >
                <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                  <Moon size={14} aria-hidden="true" className="text-[var(--text-secondary)]" />
                </span>
                <span className="min-w-0 flex-1 truncate text-base leading-relaxed text-[var(--text-primary)]">
                  {taskTitle(task)}
                </span>
              </button>
            ))}
            {!loadFailed && automations.length === 0 && !profile.routine_template && !profile.workflow_template && (
              <p className={NOTE}>
                Pide a {profile.name} en el chat que ejecute algo según una programación o cuando ocurra algo.
              </p>
            )}
          </PanelSection>
        </div>
      ) : tab === 'connectors' && onOpenComplementos && onProfileSaved ? (
        <div
          role="tabpanel"
          id={`${tabsId}-connectors-panel`}
          aria-labelledby={`${tabsId}-connectors`}
          className="custom-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-3 pt-2"
        >
          <AgentBotConnectors
            profile={profile}
            onOpenComplementos={onOpenComplementos}
            onProfileSaved={onProfileSaved}
          />
        </div>
      ) : (
        <div
          role="tabpanel"
          id={`${tabsId}-chats-panel`}
          aria-labelledby={`${tabsId}-chats`}
          className="custom-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-3 pt-2"
        >
          <div className="flex items-center gap-1.5 pb-2">
            <label className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2">
              <Search size={13} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setQuery('');
                }}
                placeholder="Buscar chats"
                aria-label={`Buscar chats de ${profile.name}`}
                className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
              />
            </label>
            <button
              type="button"
              onClick={onNewChat}
              className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-input)]"
            >
              <Plus size={13} aria-hidden="true" />
              Nuevo chat
            </button>
          </div>
          {visibleChats.map((chat) => {
            const at = chat.last_reply?.at ?? chat.updated_at;
            return (
              <button
                key={chat.id}
                type="button"
                aria-current={chat.id === sessionId ? 'true' : undefined}
                onClick={() => onSelect(chat.id)}
                className={`flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors ${
                  chat.id === sessionId ? 'bg-[var(--bg-input)]' : 'hover:bg-[var(--bg-input)]'
                }`}
              >
                <span className="flex min-w-0 items-center justify-between gap-2">
                  <span className="truncate text-base font-medium leading-relaxed text-[var(--text-primary)]">
                    {chat.title || 'Conversación'}
                  </span>
                  <time
                    dateTime={new Date(at).toISOString()}
                    className="shrink-0 text-xs tabular-nums text-[var(--text-muted)]"
                  >
                    {botActivityAge(at, now)}
                  </time>
                </span>
                {chat.last_reply?.text && (
                  <span className="truncate text-sm leading-snug text-[var(--text-secondary)]">
                    {chat.last_reply.text.replace(/\s+/g, ' ')}
                  </span>
                )}
              </button>
            );
          })}
          {visibleChats.length === 0 && (
            <p className={NOTE}>{query ? 'Ningún chat coincide.' : 'Todavía no hay chats.'}</p>
          )}
        </div>
      )}
    </aside>
  );
}
