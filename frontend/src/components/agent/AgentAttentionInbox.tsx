import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { agentApi, type AgentProactiveNotice, type AgentRunNode, type AgentSession, type AgentTask } from '../../api/agentApi';
import { onNotify } from '../../api/core';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import { TaskReplyBox } from './AgentQueuePanel';
import { AgentIdeaCard, AgentProactiveBudget, isProactiveEvent } from './AgentProactive';
import AgentTaskToEspacios from './AgentTaskToEspacios';
import AgentEspaciosActions from './AgentEspaciosActions';
import type { AgentReviewDraft } from './agentReviewDraft';
import { normalizeTrackedTaskStatus } from './trackedTaskStatus';

type Row = { kind: 'graph'; item: AgentRunNode } | { kind: 'task'; item: AgentTask };

function inboxTitle(draft: { review?: AgentReviewDraft } | null) {
  if (!draft) return 'Tareas de los Bots';
  return draft.review ? 'Enviar a revisión' : 'Crear tarea en Espacios';
}

function ProactiveBudgetToggle({ hidden }: { hidden: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div hidden={hidden} className="mb-2">
      <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        Presupuesto proactivo
      </Button>
      {open && <AgentProactiveBudget />}
    </div>
  );
}

export default function AgentAttentionInbox({
  sessions,
  onClose,
  onOpenTask,
  onOpenSession,
  onOpenEspacios,
  proposals,
}: {
  sessions: AgentSession[];
  onClose: () => void;
  onOpenTask: (task: AgentTask) => void;
  onOpenSession?: (id: string) => void;
  onOpenEspacios?: () => void;
  proposals?: ReactNode;
}) {
  const title = useId();
  const { user } = useAuth();
  const { addToast } = useToast();
  const [tasks, setTasks] = useState<AgentTask[] | null>(null);
  const [nodes, setNodes] = useState<AgentRunNode[] | null>(null);
  const [notices, setNotices] = useState<AgentProactiveNotice[]>([]);
  const [ideas, setIdeas] = useState<AgentTask[]>([]);
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ title: string; userId: string; review?: AgentReviewDraft } | null>(null);
  const exportDraft = draft && draft.userId === user?.id ? draft : null;

  const load = useCallback(async () => {
    const [taskResult, graphResult] = await Promise.allSettled([agentApi.agentTasksList(), agentApi.agentRunGraph()]);
    if (taskResult.status === 'fulfilled') {
      setTasks(taskResult.value.tasks);
      setNotices(taskResult.value.notices ?? []);
      setIdeas(taskResult.value.ideas ?? []);
    }
    if (graphResult.status === 'fulfilled') setNodes(graphResult.value.nodes);
    setLoadFailed(taskResult.status === 'rejected' || graphResult.status === 'rejected');
  }, []);

  useEffect(() => {
    void load();
    return onNotify((method, params) => {
      if (isProactiveEvent(method, params)) void load();
    });
  }, [load]);

  const actOnTask = async (action?: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action?.();
      setConfirming(null);
      await load();
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo actualizar el encargo'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const rows = new Map<string, Row>();
  for (const item of nodes ?? []) rows.set(`graph:${item.id}`, { kind: 'graph', item });
  for (const item of tasks ?? []) rows.set(`task:${item.id}`, { kind: 'task', item });
  const ordered = [...rows].sort(([, a], [, b]) =>
    (b.item.updated_at ?? b.item.created_at ?? 0) - (a.item.updated_at ?? a.item.created_at ?? 0),
  );
  const sessionName = (id: string) => {
    const session = sessions.find((item) => item.id === id);
    return [session?.profile?.name, session?.title || 'Conversación'].filter(Boolean).join(' · ');
  };

  return (
    <DialogSurface portal labelledBy={title} onClose={onClose} className="max-w-2xl p-4">
      <header className="mb-3 flex items-center gap-2">
        <h2 id={title} className="flex-1 text-md font-semibold">
          {inboxTitle(exportDraft)}
        </h2>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void actOnTask()}
          aria-label="Actualizar tareas"
          disabled={busy}
          className={exportDraft ? 'hidden' : undefined}
        >
          <RefreshCw size={14} />
        </Button>
        <Button size="sm" variant="ghost" aria-label="Cerrar Tareas de los Bots" onClick={onClose}>
          <X size={14} />
        </Button>
      </header>
      {exportDraft && onOpenEspacios ? (
        <AgentTaskToEspacios key={exportDraft.userId} userId={exportDraft.userId} taskTitle={exportDraft.title} review={exportDraft.review}
          onBack={() => setDraft(null)} onOpenEspacios={onOpenEspacios} />
      ) : null}
      <div hidden={Boolean(exportDraft)}>{proposals}</div>
      <ProactiveBudgetToggle hidden={Boolean(exportDraft)} />
      {!exportDraft && loadFailed && <p role="alert" className="mb-2 text-base text-[var(--accent-red)]">No se pudieron cargar todas las tareas.</p>}
      {!exportDraft && !loadFailed && !(rows.size + notices.length + ideas.length) && (
        <p role="status" className="text-base text-[var(--text-secondary)]">
          {tasks && nodes ? 'No hay tareas de los Bots.' : 'Cargando tareas…'}
        </p>
      )}
      <ul hidden={!!exportDraft} className="max-h-[65vh] space-y-2 overflow-y-auto">
        {ideas.map((idea) => (
          <li key={idea.id}>
            <AgentIdeaCard idea={idea} onResolved={(id) => {
              setIdeas((items) => items.filter((item) => item.id !== id));
              void load();
            }} />
          </li>
        ))}
        {[...notices].reverse().map((notice) => (
          <li key={notice.id} className="space-y-1 rounded-lg border border-[var(--border-subtle)] p-3 text-base">
            <p className="text-sm text-[var(--text-secondary)]">
              ⟦Antares⟧ {notice.kind === 'brief' ? 'Resumen matutino' : 'Aviso'} · {sessionName(notice.session_id)}
            </p>
            <p className="whitespace-pre-wrap break-words">{notice.text}</p>
            {onOpenSession && (
              <Button size="sm" variant="ghost" onClick={() => onOpenSession(notice.session_id)}>
                Abrir conversación
              </Button>
            )}
          </li>
        ))}
        {ordered.map(([key, row]) => {
          const task = row.kind === 'task' ? row.item : null;
          const node = row.kind === 'graph' ? row.item : null;
          const content = task?.content || node?.task || node?.title || 'Conversación';
          const origin = task?.origin_task_id && tasks?.find((item) => item.id === task.origin_task_id);
          const rawStatus = row.kind === 'graph' ? row.item.task_status ?? row.item.state : row.item.status;
          const context = task ? sessionName(task.session_id) : node?.agent?.name;
          const error = task?.last_error || node?.error;
          const canCancel = task && (task.kind === 'queue'
            ? task.status === 'pending' : !['delivered', 'cancelled'].includes(task.status));
          const stopId = task?.kind === 'queue' && task.status === 'delivering' ? task.session_id
            : node?.kind === 'session' && node.state === 'running' ? node.id : null;
          return (
            <li key={key} className="space-y-2 rounded-lg border border-[var(--border-subtle)] p-3 text-base">
              <p className="text-sm text-[var(--text-secondary)]">
                {[context, normalizeTrackedTaskStatus(rawStatus), rawStatus === 'cancelled' && 'Cancelada'].filter(Boolean).join(' · ')}
              </p>
              <p className="break-words font-medium">{content}</p>
              {task?.output && (
                <p className="whitespace-pre-wrap break-words text-[var(--text-secondary)]">{task.output}</p>
              )}
              {task?.proactive_summary && (
                <p className="whitespace-pre-wrap break-words text-[var(--text-secondary)]">{task.proactive_summary}</p>
              )}
              {error && <p className="break-words text-[var(--accent-red)]">{error}</p>}
              {task?.status === 'needs_input' && (
                <TaskReplyBox
                  question={task.question}
                  busy={busy}
                  onSubmit={(text) => void actOnTask(() => agentApi.agentTasksRespond(task.id, text))}
                />
              )}
              <div className="flex flex-wrap items-center gap-1">
                {(task || (node && onOpenSession)) && (
                  <Button variant="ghost" size="sm" onClick={() => task ? onOpenTask(task) : node && onOpenSession?.(node.id)}>
                    Abrir conversación
                  </Button>
                )}
                {origin && (
                  <Button variant="ghost" size="sm" onClick={() => onOpenTask(origin)}>
                    Ir a la solicitud
                  </Button>
                )}
                {task?.status === 'to_verify' && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void actOnTask(() => {
                      const runId = task.runs?.slice(-1)[0]?.id;
                      return runId ? agentApi.agentTasksVerify(task.id, runId) : agentApi.agentTasksVerify(task.id);
                    })}
                  >
                    Marcar verificado
                  </Button>
                )}
                {task && task.kind !== 'queue' && (task.status === 'blocked' || task.status === 'uncertain') && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void actOnTask(() => agentApi.agentTasksRun(task.id))}
                  >
                    Volver a ejecutar
                  </Button>
                )}
                {canCancel && (confirming === key ? <>
                  <Button size="sm" disabled={busy} onClick={() => void actOnTask(() => agentApi.agentTasksCancel(task.id))}>
                    Confirmar cancelación
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>Conservar</Button>
                </> : (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(key)}>Cancelar</Button>
                ))}
                {stopId && (
                  <Button size="sm" variant="ghost" disabled={busy}
                    onClick={() => void actOnTask(() => agentApi.agentTurnCancel(stopId))}>Detener</Button>
                )}
                {user && onOpenEspacios && (
                  <AgentEspaciosActions task={task} session={sessions.find((session) => session.id === (task?.session_id ?? node?.id))}
                    content={content} disabled={busy}
                    onDraft={(taskTitle, review) => setDraft({ title: taskTitle, review, userId: user.id })} />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </DialogSurface>
  );
}
