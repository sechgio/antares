import type { AgentRunEffect, AgentTask, AgentTaskRun, AgentTaskStatus } from '../../api/agentApi';
import { formatMoment } from '../../utils/dates';
import Button from '../ui/Button';

export const STATUS_LABELS: Record<AgentTaskStatus, string> = {
  pending: 'Programado',
  delivering: 'Entregando',
  delivered: 'Entregado',
  cancelled: 'Cancelado',
  uncertain: 'Incierto',
  needs_input: 'Espera respuesta',
  blocked: 'Bloqueado',
  to_verify: 'Por verificar',
};

const RUN_LABELS: Record<AgentTaskRun['status'], string> = {
  delivered: 'Entregado',
  failed: 'Falló',
  uncertain: 'Incierto',
  needs_input: 'Espera respuesta',
  blocked: 'Bloqueado',
};

export const TASK_STATUS_CLASSES: Record<AgentTaskStatus, string> = {
  pending: 'bg-[color-mix(in_srgb,var(--accent-primary)_10%,transparent)] text-[var(--accent-text)]',
  delivering: 'bg-[color-mix(in_srgb,var(--accent-yellow)_14%,transparent)] text-[var(--accent-yellow)]',
  delivered: 'bg-[color-mix(in_srgb,var(--accent-green)_12%,transparent)] text-[var(--accent-green)]',
  cancelled: 'bg-[var(--bg-input)] text-[var(--text-muted)]',
  uncertain: 'bg-[color-mix(in_srgb,var(--accent-red)_10%,transparent)] text-[var(--accent-red)]',
  needs_input: 'bg-[color-mix(in_srgb,var(--accent-yellow)_14%,transparent)] text-[var(--accent-yellow)]',
  blocked: 'bg-[color-mix(in_srgb,var(--accent-red)_10%,transparent)] text-[var(--accent-red)]',
  to_verify: 'bg-[color-mix(in_srgb,var(--accent-green)_12%,transparent)] text-[var(--accent-green)]',
};

export const STOP_EFFECT_LABELS: Record<AgentRunEffect, string> = {
  applied: 'Una herramienta ya informó que aplicó cambios. Revisa el resultado antes de repetir la corrida.',
  none: 'La corrida se detuvo sin aplicar cambios.',
  unknown: 'Una acción iniciada pudo aplicar cambios. Revisa el resultado antes de repetir la corrida.',
};

export default function ScheduledTaskHistory({ task, onVerify, busy }: {
  task: AgentTask; onVerify?: (runId: string) => void; busy?: boolean;
}) {
  const runs = [...(task.runs || [])].reverse();
  const events = [...(task.events || [])].reverse();
  return (
    <div className="border-t border-[var(--border-subtle)] px-3 py-2">
      {runs.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)]">Todavía no se ejecutó.</p>
      ) : (
        <ul className="space-y-1">
          {runs.map((run, index) => {
            const runId = run.id;
            const review = runId && run.status === 'delivered' && !run.noop;
            return (
              <li
                key={runId ?? `${run.at}-${index}`}
                className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]"
              >
                <span
                  className={
                    run.status === 'delivered'
                      ? 'text-[var(--accent-green)]'
                      : run.status === 'uncertain' || run.status === 'blocked'
                        ? 'text-[var(--accent-red)]'
                        : 'text-[var(--accent-yellow)]'
                  }
                >
                  {run.stopped ? 'Detenida' : run.noop ? 'Sin novedad' : review ? (run.verified_at ? 'Verificado' : 'Por verificar') : RUN_LABELS[run.status]}
                </span>
                {run.late && <span>Atrasada</span>}
                <span>{formatMoment(run.at, task.timezone)}</span>
                {run.error && <span className="min-w-0 flex-1 break-all">{run.error}</span>}
                {run.stopped && run.effect && <span>{STOP_EFFECT_LABELS[run.effect]}</span>}
                {review && !run.verified_at && onVerify && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => onVerify(runId)}>Marcar verificado</Button>
                )}
                {run.output && <p className="basis-full whitespace-pre-wrap break-words">{run.output}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {events.length > 0 && (
        <ul className="mt-2 space-y-1 border-t border-[var(--border-subtle)] pt-2" aria-label="Eventos del encargo">
          {events.map((event, index) => (
            <li
              key={`${event.at}-${index}`}
              className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]"
            >
              <span className="text-[var(--text-muted)]">{formatMoment(event.at, task.timezone)}</span>
              <span>{STATUS_LABELS[event.to] || event.to}</span>
              {event.reason && <span className="min-w-0 flex-1 break-all">{event.reason}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
