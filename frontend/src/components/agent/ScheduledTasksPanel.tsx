import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, Check, Pause, Pencil, Play, Plus, RefreshCw, X } from 'lucide-react';
import {
  agentApi, type AgentQueueState, type AgentSession, type AgentTask,
  type AgentTaskKind, type AgentTaskStatus,
} from '../../api/agentApi';
import { formatMoment } from '../../utils/dates';
import { errorMessage } from '../../utils/errors';
import { useDialog } from '../../hooks/useDialog';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import Input from '../ui/Input';
import Textarea from '../ui/Textarea';
import ThemedSelect from '../ui/ThemedSelect';
import AgentQueuePanel, { TaskReplyBox, type AgentQueueGroup } from './AgentQueuePanel';
import { calendarText } from './agentTaskSchedule';
import ScheduledTaskHistory, { STATUS_LABELS } from './ScheduledTaskHistory';
import { useScheduledRunControls } from './useScheduledRunControls';

const STATUS_CLASSES: Record<AgentTaskStatus, string> = {
  pending: 'bg-[color-mix(in_srgb,var(--accent-primary)_10%,transparent)] text-[var(--accent-text)]',
  delivering: 'bg-[color-mix(in_srgb,var(--accent-yellow)_14%,transparent)] text-[var(--accent-yellow)]',
  delivered: 'bg-[color-mix(in_srgb,var(--accent-green)_12%,transparent)] text-[var(--accent-green)]',
  cancelled: 'bg-[var(--bg-input)] text-[var(--text-muted)]',
  uncertain: 'bg-[color-mix(in_srgb,var(--accent-red)_10%,transparent)] text-[var(--accent-red)]',
  needs_input: 'bg-[color-mix(in_srgb,var(--accent-yellow)_14%,transparent)] text-[var(--accent-yellow)]',
  blocked: 'bg-[color-mix(in_srgb,var(--accent-red)_10%,transparent)] text-[var(--accent-red)]',
  to_verify: 'bg-[color-mix(in_srgb,var(--accent-green)_12%,transparent)] text-[var(--accent-green)]',
};

type TaskForm = {
  id?: string;
  kind: AgentTaskKind;
  sessionId: string;
  content: string;
  due: string;
  every: string;
  silent: boolean;
  trialId?: string;
};

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function toLocalInput(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function repeatText(ms: number): string {
  if (!ms) return 'Una vez';
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `Cada ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `Cada ${hours} h` : `Cada ${Math.round(hours / 24)} días`;
}

export default function ScheduledTasksPanel({ sessions, sessionId, onClose }: {
  sessions: AgentSession[];
  sessionId?: string;
  onClose: () => void;
}) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [queues, setQueues] = useState<AgentQueueState[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [sessionFilter, setSessionFilter] = useState(sessionId || '');
  const [form, setForm] = useState<TaskForm | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const calendarTask = form?.id ? tasks.find((task) => task.id === form.id && task.calendar) : undefined;

  useFocusTrap(dialogRef, true);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const load = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    try {
      const result = await agentApi.agentTasksList();
      setTasks(result.tasks);
      setQueues(result.queues || []);
    } catch (err) {
      if (!background) addToast({ message: errorMessage(err, 'No se pudieron leer los encargos'), type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(true), 2000);
    return () => window.clearInterval(timer);
  }, [load]);

  const { toggleSchedule, stopRun } = useScheduledRunControls(load, setBusy);

  const sessionOptions = useMemo(() => [
    { value: '', label: 'Todas las conversaciones' },
    ...sessions.map((session) => ({ value: session.id, label: session.title || 'Conversación' })),
  ], [sessions]);

  const scheduled = useMemo(() => tasks
    .filter((task) => task.kind !== 'queue')
    .filter((task) => !sessionFilter || task.session_id === sessionFilter)
    .sort((a, b) => Number(a.due_at) - Number(b.due_at)), [tasks, sessionFilter]);

  const queueGroups = useMemo(() => {
    const groups = new Map<string, AgentQueueGroup>();
    const knownSessions = new Set(sessions.map((session) => session.id));
    for (const state of queues) {
      if (!knownSessions.has(state.session_id) || (sessionFilter && state.session_id !== sessionFilter)) continue;
      groups.set(state.session_id, { sessionId: state.session_id, state, tasks: [] });
    }
    for (const task of tasks) {
      if (task.kind !== 'queue' || !knownSessions.has(task.session_id)
        || (sessionFilter && task.session_id !== sessionFilter)) continue;
      const group = groups.get(task.session_id) || { sessionId: task.session_id, tasks: [] };
      group.tasks.push(task);
      groups.set(task.session_id, group);
    }
    for (const group of groups.values()) {
      group.tasks.sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0) || a.created_at - b.created_at);
    }
    return [...groups.values()].filter((group) => group.tasks.length > 0 || group.state?.paused);
  }, [queues, tasks, sessionFilter, sessions]);

  const queueCount = queueGroups.reduce((total, group) => total + group.tasks.length, 0);
  const totalVisible = scheduled.length + queueCount;

  const createTask = (kind: AgentTaskKind) => {
    const target = sessionFilter || sessionId || sessions[0]?.id || '';
    setForm({
      kind, sessionId: target, content: '',
      due: kind === 'schedule' ? toLocalInput(Date.now() + 10 * 60000) : '',
      every: '', silent: false,
    });
  };

  const editTask = (task: AgentTask) => {
    setForm({
      id: task.id,
      kind: 'schedule',
      sessionId: task.session_id,
      content: task.content,
      due: toLocalInput(task.due_at),
      every: task.interval_ms ? String(Math.round(task.interval_ms / 60000)) : '',
      silent: !!task.silent,
    });
  };

  const save = async () => {
    if (!form) return;
    const content = form.content.trim();
    const queued = form.kind === 'queue';
    const due = new Date(form.due);
    const every = form.every.trim() ? Number(form.every.trim()) : null;
    if (!form.sessionId || !content || (!queued && !calendarTask && Number.isNaN(due.getTime()))) {
      addToast({ message: queued ? 'Indica la conversación y el encargo' : 'Indica la conversación, el encargo y una fecha válida', type: 'error' });
      return;
    }
    if (!queued && every !== null && (!Number.isInteger(every) || every < 1 || every > 525600)) {
      addToast({ message: 'La repetición debe estar entre 1 y 525600 minutos', type: 'error' });
      return;
    }
    setBusy('save');
    try {
      await agentApi.agentTasksSave(queued
        ? { session_id: form.sessionId, kind: 'queue', content }
        : {
          session_id: form.sessionId,
          ...(form.id ? { id: form.id } : {}),
          kind: 'schedule',
          content,
          ...(calendarTask ? {} : { due_at: due.toISOString(), every_minutes: every, timezone: localTimezone() }),
          silent: form.silent,
          ...(form.trialId ? { trial_id: form.trialId } : {}),
        });
      setForm(null);
      await load();
      addToast({ message: queued ? 'Encargo añadido a la cola' : form.id ? 'Encargo actualizado' : 'Encargo programado', type: 'success' });
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo guardar el encargo'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const toggleQueue = async (queue: AgentQueueState) => {
    setBusy(`queue:${queue.session_id}`);
    try {
      await agentApi.agentTasksQueue(queue.session_id, queue.paused ? 'resume' : 'pause');
      await load();
      addToast({ message: queue.paused ? 'Cola reanudada' : 'Cola pausada', type: 'success' });
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo cambiar la cola'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const run = async (task: AgentTask) => {
    setBusy(task.id);
    try {
      await agentApi.agentTasksRun(task.id);
      await load();
      addToast({ message: 'Encargo enviado a ejecutar', type: 'success' });
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo ejecutar el encargo'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const respond = async (task: AgentTask, response: string) => {
    setBusy(task.id);
    try {
      await agentApi.agentTasksRespond(task.id, response);
      await load();
      addToast({ message: 'Respuesta enviada al encargo', type: 'success' });
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo enviar la respuesta'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const verify = async (task: AgentTask, runId?: string) => {
    setBusy(task.id);
    try {
      await agentApi.agentTasksVerify(task.id, runId);
      await load();
      addToast({ message: 'Encargo verificado', type: 'success' });
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo verificar el encargo'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };
  const verifyLatest = (task: AgentTask) => void verify(task, task.runs?.slice(-1)[0]?.id);
  const cancel = async (task: AgentTask) => {
    const ok = await confirm({
      title: 'Cancelar encargo',
      description: `Se cancelará «${task.content.slice(0, 120)}». No se enviará de nuevo.`,
      confirmLabel: 'Cancelar encargo',
      cancelLabel: 'Conservar',
      type: 'destructive',
    });
    if (!ok) return;
    setBusy(task.id);
    try {
      await agentApi.agentTasksCancel(task.id);
      await load();
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo cancelar el encargo'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-testid="agent-tasks-overlay"
      className="fixed inset-0 z-menu-raised flex items-center justify-center bg-[color-mix(in_srgb,var(--bg-base)_88%,transparent)] p-4 backdrop-blur-[6px]"
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Encargos programados"
        className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-lg"
      >
        <header className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex size-9 items-center justify-center rounded-lg border border-[var(--accent-primary)] text-[var(--accent-text)]">
            <CalendarClock size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-md font-semibold text-[var(--text-primary)]">Encargos programados</h2>
            <p className="text-sm text-[var(--text-secondary)]">
              Los encargos se ejecutan a su hora. Los atrasados se entregan una sola vez y los interrumpidos se reanudan al abrir.
              Tras tres fallos seguidos, la rutina se detiene y aparece en «Tareas de los Bots». Con Antares abierto, la cola ejecuta un encargo a la vez por conversación, en orden.
            </p>
          </div>
          <Button variant="ghost" size="none" className="flex size-7 items-center justify-center" aria-label="Cerrar encargos programados" onClick={onClose}>
            <X size={16} />
          </Button>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-5 py-3">
          <div className="w-56"><ThemedSelect aria-label="Filtrar encargos por conversación" value={sessionFilter}
            onChange={setSessionFilter} options={sessionOptions} /></div>
          <span className="min-w-0 flex-1 text-sm text-[var(--text-secondary)]">{totalVisible} encargo{totalVisible === 1 ? '' : 's'}</span>
          <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading} aria-label="Actualizar encargos">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Actualizar
          </Button>
          <Button variant="ghost" size="sm" onClick={() => createTask('queue')} disabled={!sessions.length}>
            <Plus size={14} /> Añadir a la cola
          </Button>
          <Button size="sm" onClick={() => createTask('schedule')} disabled={!sessions.length}>
            <Plus size={14} /> Nuevo encargo
          </Button>
        </div>

        <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {form && (
            <form
              className="mb-3 space-y-3 rounded-xl border border-[var(--accent-primary)] bg-[var(--bg-elevated)] p-3"
              onSubmit={(event) => { event.preventDefault(); void save(); }}
            >
              <div className="flex items-center gap-2">
                <h3 className="min-w-0 flex-1 text-base font-semibold text-[var(--text-primary)]">
                  {form.kind === 'queue' ? 'Nuevo encargo en cola' : form.id ? 'Editar encargo' : 'Nuevo encargo'}
                </h3>
                <Button variant="ghost" size="none" className="flex size-6 items-center justify-center"
                  aria-label="Descartar borrador" onClick={() => setForm(null)}><X size={14} /></Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-sm text-[var(--text-secondary)]">
                  Conversación
                  <ThemedSelect aria-label="Conversación del encargo" value={form.sessionId} disabled={!!form.id}
                    onChange={(value) => setForm({ ...form, sessionId: value })} options={sessions.map((session) => ({
                      value: session.id, label: session.title || 'Conversación',
                    }))} />
                </label>
                {form.kind === 'schedule' && !calendarTask ? (
                  <label className="space-y-1 text-sm text-[var(--text-secondary)]">
                    Fecha y hora
                    <Input type="datetime-local" aria-label="Fecha y hora" required value={form.due}
                      onChange={(event) => setForm({ ...form, due: event.target.value })} className="w-full" />
                  </label>
                ) : form.kind === 'queue' && (
                  <div className="space-y-1 text-sm text-[var(--text-secondary)]">
                    Ejecución
                    <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm">
                      En orden, cuando la conversación quede libre.
                    </p>
                  </div>
                )}
              </div>
              <label className="block space-y-1 text-sm text-[var(--text-secondary)]">
                Contenido
                <Textarea aria-label="Contenido del encargo" required rows={3} maxLength={12000} value={form.content}
                  onChange={(event) => setForm({ ...form, content: event.target.value })} className="w-full" />
              </label>
              {form.kind === 'schedule' && (
                <>
                  <div className="grid items-end gap-3 sm:grid-cols-2">
                    {!calendarTask && <label className="space-y-1 text-sm text-[var(--text-secondary)]">
                      Repetir cada (minutos)
                      <Input type="number" min={1} max={525600} aria-label="Repetición en minutos" value={form.every}
                        onChange={(event) => setForm({ ...form, every: event.target.value })} placeholder="Una sola vez" className="w-full" />
                    </label>}
                    <label className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
                      <input type="checkbox" aria-label="Sin aviso al iniciar" checked={form.silent}
                        onChange={(event) => setForm({ ...form, silent: event.target.checked })} />
                      Sin aviso al iniciar (token de silencio)
                    </label>
                  </div>
                  <p className="break-words text-xs text-[var(--text-muted)]">{calendarTask ? calendarText(calendarTask) : `Zona horaria: ${localTimezone()}`}</p>
                </>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" type="button" onClick={() => setForm(null)}>Cancelar</Button>
                <Button size="sm" type="submit" disabled={busy !== null}>
                  {form.kind === 'queue' ? 'Encolar encargo' : form.id ? 'Guardar cambios' : 'Programar encargo'}
                </Button>
              </div>
            </form>
          )}

          {loading ? (
            <p className="py-8 text-center text-base text-[var(--text-secondary)]">Cargando encargos…</p>
          ) : (
            <>
              {queueGroups.length > 0 && (
                <AgentQueuePanel
                  groups={queueGroups}
                  sessions={sessions}
                  busy={busy}
                  onToggle={(next) => void toggleQueue(next)}
                  onCancel={(task) => void cancel(task)}
                  onStop={(task) => void stopRun(task)}
                  onRespond={(task, response) => void respond(task, response)}
                  onVerify={verifyLatest}
                  onScheduleTrial={(task) => setForm({
                    kind: 'schedule', sessionId: task.session_id, trialId: task.id,
                    content: `Ejecuta ${task.procedure_trial?.title ?? 'el procedimiento comprobado'}.`,
                    due: toLocalInput(Date.now() + 10 * 60000), every: '1440', silent: false,
                  })}
                />
              )}
              {scheduled.length === 0 && queueGroups.length === 0 ? (
                <p className="py-8 text-center text-base text-[var(--text-secondary)]">No hay encargos programados ni en cola.</p>
              ) : scheduled.length > 0 ? (
                <ul className="space-y-2" aria-label="Lista de encargos programados">
                  {scheduled.map((task) => {
                    const stopped = task.status === 'cancelled' && !task.interval_ms && !task.calendar && task.runs?.slice(-1)[0]?.stopped;
                    return (
                      <li key={task.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                          <span className={`rounded-full px-2 py-0.5 text-2xs font-semibold uppercase tracking-eyebrow ${STATUS_CLASSES[task.status]}`}>
                            {stopped ? 'Detenido' : STATUS_LABELS[task.status]}
                          </span>
                          <span className="min-w-0 flex-1 break-words text-base font-medium text-[var(--text-primary)]">{task.content}</span>
                          <span className="max-w-48 truncate text-xs text-[var(--text-muted)]">
                            {sessions.find((session) => session.id === task.session_id)?.title || task.session_id}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-2 text-xs text-[var(--text-secondary)]">
                          <span>{formatMoment(task.due_at, task.timezone)}{task.calendar ? '' : ` · ${task.timezone || localTimezone()}`}</span>
                          <span>{task.calendar ? calendarText(task) : repeatText(task.interval_ms)}</span>
                          {task.silent && <span className="text-[var(--accent-yellow)]">Silencioso</span>}
                          {task.paused && <span className="text-[var(--accent-yellow)]">Próximas corridas pausadas</span>}
                          {task.last_error && <span className="break-all text-[var(--accent-red)]">{task.last_error}</span>}
                        </div>
                        {task.output && task.status !== 'pending' && (
                          <p className="line-clamp-3 break-words px-3 pb-2 text-sm text-[var(--text-secondary)]">{task.output}</p>
                        )}
                        {task.status === 'needs_input' && (
                          <div className="px-3 pb-2">
                            <TaskReplyBox question={task.question} busy={busy !== null}
                              onSubmit={(response) => void respond(task, response)} />
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] px-2 py-1.5">
                          {!task.paused && task.status !== 'delivering' && task.status !== 'cancelled' && task.status !== 'delivered' && (
                            <Button variant="ghost" size="sm" aria-label={`Ejecutar ahora: ${task.content.slice(0, 60)}`}
                              disabled={busy !== null} onClick={() => void run(task)}>
                              <Play size={12} /> Ejecutar ahora
                            </Button>
                          )}
                          {task.status === 'pending' && (
                            <Button variant="ghost" size="sm" aria-label={`Editar encargo: ${task.content.slice(0, 60)}`}
                              disabled={busy !== null} onClick={() => editTask(task)}>
                              <Pencil size={12} /> Editar
                            </Button>
                          )}
                          {task.status === 'to_verify' && (
                            <Button variant="ghost" size="sm" aria-label={`Marcar verificado: ${task.content.slice(0, 60)}`}
                              disabled={busy !== null} onClick={() => verifyLatest(task)}>
                              <Check size={12} /> Verificado
                            </Button>
                          )}
                          {(task.status === 'pending' || task.status === 'delivering' || task.status === 'needs_input') && (
                            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void toggleSchedule(task)}>
                              <Pause size={12} /> {task.paused ? 'Reanudar próximas corridas' : 'Pausar próximas corridas'}
                            </Button>
                          )}
                          {task.status === 'delivering' && task.active_run_id && (
                            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void stopRun(task)}>
                              <X size={12} /> Detener esta corrida
                            </Button>
                          )}
                          {task.status !== 'delivering' && task.status !== 'cancelled' && task.status !== 'delivered' && (
                            <Button variant="ghost" size="sm" aria-label={`Cancelar encargo: ${task.content.slice(0, 60)}`}
                              disabled={busy !== null} onClick={() => void cancel(task)}>
                              <Pause size={12} /> Cancelar
                            </Button>
                          )}
                          <span className="flex-1" />
                          <Button variant="ghost" size="sm" aria-label={`Historial de ejecuciones: ${task.content.slice(0, 60)}`}
                            onClick={() => setExpanded((current) => current === task.id ? null : task.id)}>
                            {expanded === task.id ? 'Ocultar historial' : `Historial (${task.runs?.length || 0})`}
                          </Button>
                        </div>
                        {expanded === task.id && (
                          <ScheduledTaskHistory task={task} busy={busy !== null} onVerify={(runId) => void verify(task, runId)} />
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
