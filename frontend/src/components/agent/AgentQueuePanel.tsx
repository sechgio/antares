import { useState } from 'react';
import { Check, Pause, Play, X } from 'lucide-react';
import type {
  AgentQueuePauseReason, AgentQueueState, AgentSession, AgentTask, AgentTaskStatus,
} from '../../api/agentApi';
import Button from '../ui/Button';
import { STOP_EFFECT_LABELS } from './ScheduledTaskHistory';
import Textarea from '../ui/Textarea';
import PortableWorkflowDraft from './PortableWorkflowDraft';

export interface AgentQueueGroup {
  sessionId: string;
  state?: AgentQueueState;
  tasks: AgentTask[];
}

const QUEUE_STATUS_CLASSES: Record<AgentTaskStatus, string> = {
  pending: 'bg-[color-mix(in_srgb,var(--accent-primary)_10%,transparent)] text-[var(--accent-text)]',
  delivering: 'bg-[color-mix(in_srgb,var(--accent-yellow)_14%,transparent)] text-[var(--accent-yellow)]',
  delivered: 'bg-[color-mix(in_srgb,var(--accent-green)_12%,transparent)] text-[var(--accent-green)]',
  cancelled: 'bg-[var(--bg-input)] text-[var(--text-muted)]',
  uncertain: 'bg-[color-mix(in_srgb,var(--accent-red)_10%,transparent)] text-[var(--accent-red)]',
  needs_input: 'bg-[color-mix(in_srgb,var(--accent-yellow)_14%,transparent)] text-[var(--accent-yellow)]',
  blocked: 'bg-[color-mix(in_srgb,var(--accent-red)_10%,transparent)] text-[var(--accent-red)]',
  to_verify: 'bg-[color-mix(in_srgb,var(--accent-green)_12%,transparent)] text-[var(--accent-green)]',
};

function queueReasonText(reason: AgentQueuePauseReason | undefined): string {
  if (reason === 'continuation') return 'En pausa porque el turno anterior necesita reanudarse.';
  if (reason === 'failed') return 'En pausa tras un encargo fallido; revísalo antes de reanudar.';
  if (reason === 'cancelled') return 'En pausa porque se detuvo el turno en curso.';
  return 'La cola está pausada; los encargos pendientes esperan a que la reanudes.';
}

function taskStatusLabel(task: AgentTask, queue: AgentQueueState | undefined): string {
  if (task.kind !== 'queue') return '';
  if (task.status === 'pending') return queue?.paused ? 'En pausa' : 'En cola';
  if (task.status === 'delivering') return 'Ejecutando';
  if (task.status === 'delivered' || task.status === 'cancelled') return finishedLabel(task);
  if (task.status === 'needs_input') return 'Espera respuesta';
  if (task.status === 'blocked') return 'Bloqueado';
  if (task.status === 'to_verify') return 'Por verificar';
  return 'Incierto';
}

function finishedLabel(task: AgentTask) {
  const run = task.runs?.slice(-1)[0];
  if (task.status === 'cancelled') return run?.stopped ? 'Detenido' : 'Cancelado';
  return run?.noop ? 'Sin novedad' : 'Completado';
}

function taskLabel(task: AgentTask) {
  return task.procedure_trial?.routine_sample ? task.procedure_trial.title : task.content;
}

function canConfirmTrial(task: AgentTask) {
  const run = task.runs?.slice(-1)[0];
  return task.status === 'delivered' && task.procedure_trial && run?.noop && run.id && !run.verified_at;
}

function canScheduleTrial(task: AgentTask) {
  const run = task.runs?.slice(-1)[0];
  return task.status === 'delivered' && task.procedure_trial && !task.procedure_trial.field_report && !task.procedure_trial.routine_sample && (
    run?.verified_at || (!run?.id && task.events?.some((event) => event.from === 'to_verify' && event.to === 'delivered'))
  );
}

const replyStyles = {
  inline: {
    label: (question?: string) => question,
    wrapper: 'space-y-2',
    question: 'break-words text-sm font-medium',
    input: 'block w-full !border-[var(--border-medium)] !bg-[var(--bg-surface)]',
    button: 'disabled:!text-[var(--text-primary)] motion-safe:enabled:active:scale-[0.97]',
  },
  panel: {
    label: replyQuestion,
    wrapper: 'w-full space-y-1.5 rounded-lg border border-[color:color-mix(in_srgb,var(--accent-yellow)_40%,transparent)] bg-[var(--bg-input)] px-3 py-2',
    question: 'break-words text-sm text-[var(--accent-yellow)]',
    input: 'w-full',
    button: '',
  },
};

function replyQuestion(question?: string) {
  return question ? 'Espera tu respuesta: ' + question : 'Espera tu respuesta.';
}

export function TaskReplyBox({ question, busy, onSubmit, inline }: {
  question?: string;
  busy: boolean;
  onSubmit: (response: string) => void;
  inline?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const text = draft.trim();
  const disabled = busy || !text;
  const submit = () => {
    if (disabled) return;
    onSubmit(text);
    setDraft('');
  };
  const styles = inline ? replyStyles.inline : replyStyles.panel;
  return (
    <div className={styles.wrapper}>
      <p className={styles.question}>{styles.label(question)}</p>
      <Textarea
        aria-label="Respuesta para el encargo"
        rows={2}
        maxLength={4000}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        className={styles.input}
        placeholder="Escribe tu respuesta…"
      />
      <div className="flex justify-end">
        <Button size="sm" disabled={disabled} onClick={submit} className={styles.button}>
          Responder
        </Button>
      </div>
    </div>
  );
}

export default function AgentQueuePanel({ groups, sessions, busy, onToggle, onCancel, onStop, onRespond, onVerify, onScheduleTrial }: {
  groups: AgentQueueGroup[];
  sessions: AgentSession[];
  busy: string | null;
  onToggle: (queue: AgentQueueState) => void;
  onCancel: (task: AgentTask) => void;
  onStop: (task: AgentTask) => void;
  onRespond: (task: AgentTask, response: string) => void;
  onVerify: (task: AgentTask) => void;
  onScheduleTrial?: (task: AgentTask) => void;
}) {
  return (
    <section className="mb-4 space-y-2" aria-label="Cola de trabajo">
      {groups.map((group) => {
        const sessionTitle = sessions.find((session) => session.id === group.sessionId)?.title || group.sessionId;
        const pendingCount = group.tasks.filter((task) => task.status === 'pending').length;
        const runningCount = group.tasks.filter((task) => task.status === 'delivering').length;
        const paused = !!group.state?.paused;
        return (
          <div key={group.sessionId} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
              <h3 className="min-w-0 flex-1 break-words text-base font-semibold text-[var(--text-primary)]">
                Cola de {sessionTitle}
              </h3>
              <span className="text-xs text-[var(--text-secondary)]">
                {pendingCount} en cola{runningCount ? ' · 1 ejecutando' : ''}
              </span>
              <Button variant="ghost" size="sm" disabled={busy !== null}
                aria-label={`${paused ? 'Reanudar' : 'Pausar'} cola de ${sessionTitle}`}
                onClick={() => onToggle(group.state || {
                  session_id: group.sessionId, paused: false, pending: pendingCount, running: runningCount,
                })}>
                {paused ? <Play size={12} /> : <Pause size={12} />} {paused ? 'Reanudar' : 'Pausar'}
              </Button>
            </div>
            {paused && (
              <p className="border-b border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--accent-yellow)]">
                {queueReasonText(group.state?.paused_reason)}
              </p>
            )}
            {group.tasks.length === 0 ? (
              <p className="px-3 py-2 text-sm text-[var(--text-secondary)]">La cola está vacía.</p>
            ) : (
              <ul className="divide-y divide-[var(--border-subtle)]">
                {group.tasks.map((task) => (
                  <li key={task.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-2xs font-semibold uppercase tracking-eyebrow ${QUEUE_STATUS_CLASSES[task.status]}`}>
                      {taskStatusLabel(task, group.state)}
                    </span>
                    <span className="min-w-0 flex-1 break-words text-base text-[var(--text-primary)]">{taskLabel(task)}</span>
                    {task.procedure_trial?.routine_sample && task.output && (
                      <p className="w-full whitespace-pre-wrap break-words text-sm text-[var(--text-secondary)]">{task.output}</p>
                    )}
                    {task.last_error && <span className="w-full break-all text-xs text-[var(--accent-red)]">{task.last_error}</span>}
                    {task.runs?.slice(-1)[0]?.stopped && (
                      <span className="w-full text-xs text-[var(--text-secondary)]">
                        {STOP_EFFECT_LABELS[task.runs.slice(-1)[0]?.effect ?? 'unknown']}
                      </span>
                    )}
                    {task.status === 'pending' && (
                      <Button variant="ghost" size="sm" disabled={busy !== null}
                        aria-label={`Cancelar de la cola: ${taskLabel(task).slice(0, 60)}`}
                        onClick={() => onCancel(task)}>
                        <X size={12} /> Cancelar
                      </Button>
                    )}
                    {task.status === 'delivering' && task.active_run_id && (
                      <Button variant="ghost" size="sm" disabled={busy !== null}
                        aria-label={`Detener esta corrida: ${taskLabel(task).slice(0, 60)}`}
                        onClick={() => onStop(task)}>
                        <X size={12} /> Detener esta corrida
                      </Button>
                    )}
                    {(task.status === 'to_verify' || canConfirmTrial(task)) && (
                      <Button variant="ghost" size="sm" disabled={busy !== null}
                        aria-label={`Marcar verificado: ${taskLabel(task).slice(0, 60)}`}
                        onClick={() => onVerify(task)}>
                        <Check size={12} /> {task.procedure_trial?.routine_sample ? 'Confirmar ensayo' : task.procedure_trial ? `Confirmar ensayo v${task.procedure_trial.version}` : 'Verificado'}
                      </Button>
                    )}
                    {canScheduleTrial(task) && onScheduleTrial && (
                      <Button variant="ghost" size="sm" disabled={busy !== null}
                        onClick={() => onScheduleTrial(task)}>Programar rutina</Button>
                    )}
                    {canScheduleTrial(task) && !task.procedure_trial?.id?.startsWith('portable-workflow:') && (
                      <PortableWorkflowDraft trial={task} disabled={busy !== null} />
                    )}
                    {task.status === 'needs_input' && (
                      <TaskReplyBox question={task.question} busy={busy !== null}
                        onSubmit={(response) => onRespond(task, response)} />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </section>
  );
}
