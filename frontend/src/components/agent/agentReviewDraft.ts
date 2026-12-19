import type { AgentSession, AgentTask } from '../../api/agentApi';
import type { AgentReviewSource } from '../espacios/utils/agentReviewSource';
import { STATUS_LABELS } from './ScheduledTaskHistory';

export interface AgentReviewDraft {
  description: string;
  source: AgentReviewSource;
}

export function isReviewableAgentSource(session: AgentSession | undefined): boolean {
  return Boolean(session && !session.incognito && !session.incognito_periods?.length);
}

const pendingByStatus = {
  pending: 'Esperar la ejecución antes de revisar el resultado.',
  delivering: 'Esperar a que termine la corrida.',
  delivered: 'Abrir el resultado y comprobar que cumple el encargo.',
  cancelled: 'Confirmar si todavía se necesita el encargo.',
  uncertain: 'Comprobar qué cambió antes de decidir si se repite.',
  needs_input: 'Resolver la pregunta en la conversación de origen.',
  blocked: 'Revisar el bloqueo en la conversación de origen.',
  to_verify: 'Validar el resultado antes de marcarlo como verificado.',
} satisfies Record<AgentTask['status'], string>;

function evidenceSummary(run: NonNullable<AgentTask['runs']>[number] | undefined): string {
  if (run?.verified_at) return 'Corrida marcada como verificada.';
  if (run?.evidence?.status === 'checked' && Array.isArray(run.evidence.outputs) && run.evidence.outputs.length > 0)
    return `${run.evidence.outputs.length} comprobante(s) de salida. No equivale a revisión humana.`;
  return 'Sin comprobantes de salida confirmados.';
}

export function buildAgentReviewDraft(task: AgentTask, session: AgentSession | undefined): AgentReviewDraft | null {
  if (!isReviewableAgentSource(session)) return null;
  const run = task.runs?.slice(-1)[0];
  const pending =
    task.status === 'delivered' && run?.verified_at
      ? 'No queda una verificación pendiente en esta corrida.'
      : pendingByStatus[task.status];
  return {
    description: [
      `Estado del encargo al enviar: ${STATUS_LABELS[task.status]}.`,
      `Evidencia de la última corrida registrada: ${evidenceSummary(run)}`,
      `Pendiente: ${pending}`,
    ].join('\n'),
    source: { sessionId: task.session_id, taskId: task.id, ...(run?.id ? { runId: run.id } : {}) },
  };
}
