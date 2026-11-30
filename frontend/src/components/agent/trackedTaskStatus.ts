import type { AgentRunState, AgentTaskStatus } from '../../api/agentApi';
import type { AgentPlanStatus } from '../../api/agentPlan';

type SourceStatus = AgentRunState | AgentTaskStatus | AgentPlanStatus | 'working';
type TrackedTaskStatus = 'Pendiente' | 'En curso' | 'Esperando al usuario' | 'Bloqueada' | 'Hecha' | 'Fallida';

const STATUS: Record<SourceStatus, TrackedTaskStatus> = {
  pending: 'Pendiente',
  queued: 'Pendiente',
  working: 'En curso',
  running: 'En curso',
  delivering: 'En curso',
  in_progress: 'En curso',
  waiting_approval: 'Esperando al usuario',
  needs_input: 'Esperando al usuario',
  to_verify: 'Esperando al usuario',
  blocked: 'Bloqueada',
  uncertain: 'Bloqueada',
  cancelled: 'Bloqueada',
  delivered: 'Hecha',
  done: 'Hecha',
  failed: 'Fallida',
};

export function normalizeTrackedTaskStatus(status: SourceStatus): TrackedTaskStatus {
  return STATUS[status];
}
