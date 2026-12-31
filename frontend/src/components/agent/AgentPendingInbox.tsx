import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock3,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { agentApi, type AgentDecisionTarget, type AgentPendingItem, type AgentSession } from '../../api/agentApi';
import { onNotify } from '../../api/core';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import { TaskReplyBox } from './AgentQueuePanel';
import { methodLabel } from './methodLabels';

type Props = {
  sessions: AgentSession[];
  onOpen: (session: string, target?: AgentDecisionTarget) => void;
  onTasks: () => void;
};

function usePending() {
  const [inbox, setInbox] = useState<Awaited<ReturnType<typeof agentApi.agentInboxList>> | null>(null);
  const [error, setError] = useState('');
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++revision.current;
    try {
      const result = await agentApi.agentInboxList(true);
      if (id !== revision.current) return;
      setInbox(result);
      setError(result.incomplete || !result.pending ? 'No se pudieron consultar todos los chats y rutinas.' : '');
    } catch {
      if (id === revision.current) setError('No se pudo actualizar la bandeja. Vuelve a intentarlo.');
    }
  }, []);

  useEffect(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = onNotify((method, params) => {
      if (method !== 'agent.changed' || (params && typeof params === 'object' && 'partial' in params)) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 400);
    });
    return () => {
      revision.current++;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [refresh]);
  return { inbox, error, refresh, setError };
}

const press = 'motion-safe:enabled:active:scale-[0.97]';
const iconButton = `size-8 ${press}`;

function PendingRow({
  item,
  title,
  busy,
  open,
  act,
}: {
  item: AgentPendingItem;
  title?: string;
  busy: boolean;
  open: () => void;
  act: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const { label, detail, method, task_id, question, can_resume } = item;
  const Icon = method ? ShieldCheck : task_id ? Clock3 : MessageSquare;
  return (
    <li className="flex items-start gap-3 py-4">
      <span className="hidden size-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] sm:flex">
        <Icon size={16} aria-hidden="true" />
      </span>
      <div className="grid min-w-0 flex-1 gap-x-4 gap-y-2 sm:grid-cols-[1fr_auto]">
        <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
          <div className="flex items-baseline gap-2">
            <h3 className="text-base font-medium">{label}</h3>
            {title && (
              <span title={title} className="max-w-[50%] truncate text-sm text-[var(--text-muted)]">
                <span aria-hidden="true" className="mr-2">
                  ·
                </span>
                {title}
              </span>
            )}
          </div>
          {method && <p className="text-sm font-medium">{methodLabel(method)}</p>}
          {detail && detail !== method && (
            <p className="text-sm leading-relaxed text-[var(--text-secondary)]">{detail}</p>
          )}
        </div>
        {item.session_id && (
          <Button
            variant="secondary"
            size="sm"
            className={`justify-self-start self-center whitespace-nowrap ${press}`}
            onClick={open}
          >
            Abrir chat <ArrowUpRight size={14} aria-hidden="true" />
          </Button>
        )}
        {task_id && question && (
          <div className="col-span-full min-w-0">
            <TaskReplyBox
              inline
              question={question}
              busy={busy}
              onSubmit={(text) => void act(() => agentApi.agentTasksRespond(task_id, text))}
            />
          </div>
        )}
        {task_id && can_resume && (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            className={`col-span-full justify-self-start ${press}`}
            onClick={() => void act(() => agentApi.agentTasksPause(task_id, false))}
          >
            Reanudar rutina
          </Button>
        )}
      </div>
    </li>
  );
}

function PendingDialog({ sessions, onOpen, onTasks, close }: Props & { close: () => void }) {
  const { inbox, error, refresh, setError } = usePending();
  const [busy, setBusy] = useState(false);
  const rows: AgentPendingItem[] = (inbox?.needs_you ?? []).map((item) => ({
    id: item.id,
    label: item.title,
    session_id: item.session_id ?? '',
    detail: item.ask,
    target: item.target,
  }));
  rows.push(...(inbox?.pending ?? []));
  const briefs = inbox?.briefs?.slice().sort((a, b) => b.at - a.at) ?? [];
  const day = briefs.length ? new Date(briefs[0].at).toLocaleDateString() : '';
  const daily = briefs.filter((item) => new Date(item.at).toLocaleDateString() === day);
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(errorMessage(cause, 'No se pudo actualizar la rutina.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogSurface portal labelledBy="pending-title" onClose={close} className="flex max-w-xl flex-col shadow-md">
      <header className="flex shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] py-3 pl-5 pr-3">
        <h2 id="pending-title" className="text-md font-semibold tracking-tight">
          Pendiente de ti
        </h2>
        {rows.length > 0 && (
          <span
            aria-hidden="true"
            className="ml-1 rounded-md bg-[var(--bg-elevated)] px-1.5 text-xs font-medium tabular-nums text-[var(--text-secondary)]"
          >
            {rows.length}
          </span>
        )}
        <Button
          size="none"
          variant="ghost"
          className={`ml-auto ${iconButton}`}
          aria-label="Actualizar pendientes"
          title="Actualizar pendientes"
          disabled={busy}
          onClick={() => void refresh()}
        >
          <RefreshCw size={15} aria-hidden="true" />
        </Button>
        <Button
          size="none"
          variant="ghost"
          className={iconButton}
          aria-label="Cerrar pendientes"
          title="Cerrar"
          onClick={close}
        >
          <X size={17} aria-hidden="true" />
        </Button>
      </header>
      <div className="custom-scrollbar min-h-0 max-h-[60dvh] overflow-y-auto overscroll-contain px-5">
        {error && (
          <p
            role="alert"
            className="sticky top-0 z-10 flex items-start gap-2 bg-[var(--bg-base)] py-3 text-sm text-[var(--accent-red)] [overflow-wrap:anywhere]"
          >
            <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            {error}
          </p>
        )}
        {!error && !rows.length && (
          <p
            role="status"
            className="flex flex-col items-center gap-3 py-9 text-center text-base text-[var(--text-secondary)]"
          >
            {inbox ? (
              <CircleCheck size={24} className="text-[var(--accent-green)]" aria-hidden="true" />
            ) : (
              <RefreshCw size={24} className="motion-safe:animate-spin" aria-hidden="true" />
            )}
            {inbox ? 'No hay decisiones pendientes.' : 'Consultando chats y rutinas…'}
          </p>
        )}
        {rows.length > 0 && (
          <ul
            aria-label={rows.length === 1 ? '1 pendiente' : `${rows.length} pendientes`}
            className="divide-y divide-[var(--border-subtle)]"
          >
            {rows.map((item) => (
              <PendingRow
                key={item.id}
                item={item}
                title={sessions.find((session) => session.id === item.session_id)?.title}
                busy={busy}
                act={act}
                open={() => {
                  close();
                  onOpen(item.session_id, item.target);
                }}
              />
            ))}
          </ul>
        )}
        {day && (
          <details className="group border-t border-[var(--border-subtle)] text-sm">
            <summary className="flex cursor-pointer items-center gap-2 py-3 font-medium">
              <ChevronRight size={14} className="group-open:rotate-90" aria-hidden="true" />
              Resumen diario <span className="ml-auto font-normal text-[var(--text-secondary)]">{day}</span>
            </summary>
            <div className="space-y-3 pb-4">
              {daily.map((brief) => (
                <div key={brief.id} className="break-words">
                  <p className="font-medium">{sessions.find((item) => item.id === brief.session_id)?.title}</p>
                  <p className="whitespace-pre-wrap text-[var(--text-secondary)]">{brief.text}</p>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
      <footer className="flex shrink-0 justify-end border-t border-[var(--border-subtle)] p-2">
        <Button
          variant="ghost"
          size="sm"
          className={press}
          onClick={() => {
            close();
            onTasks();
          }}
        >
          Ver todas las tareas <ArrowRight size={14} aria-hidden="true" />
        </Button>
      </footer>
    </DialogSurface>
  );
}

export default function AgentPendingInbox(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" className="grow" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Bell size={16} aria-hidden="true" /> Pendiente de ti
      </Button>
      {open && <PendingDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}
