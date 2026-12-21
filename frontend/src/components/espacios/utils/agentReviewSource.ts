import { reportFrontendError } from '../../../utils/observability';

export interface AgentReviewSource {
  sessionId: string;
  taskId: string;
  runId?: string;
}

export const AGENT_REVIEW_SOURCE_EVENT = 'antares:open-agent-review-source';

const storageKey = (userId: string, tareaId: string) =>
  `antares:review-source:v1:${encodeURIComponent(userId)}:${encodeURIComponent(tareaId)}`;

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200;

function isSource(value: unknown): value is AgentReviewSource {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'sessionId' in value &&
    validId(value.sessionId) &&
    'taskId' in value &&
    validId(value.taskId) &&
    (!('runId' in value) || validId(value.runId)),
  );
}

export function saveAgentReviewSource(userId: string, tareaId: string, source: AgentReviewSource): void {
  localStorage.setItem(storageKey(userId, tareaId), JSON.stringify(source));
}

export function readAgentReviewSource(
  userId?: string | null,
  tareaId?: string,
): AgentReviewSource | 'unreadable' | null {
  if (!userId || !tareaId) return null;
  try {
    const stored = localStorage.getItem(storageKey(userId, tareaId));
    if (stored === null) return null;
    const value: unknown = JSON.parse(stored);
    return isSource(value) ? value : 'unreadable';
  } catch {
    reportFrontendError({ kind: 'storage_error', view: 'espacios', name: 'AgentReviewSourceReadError' });
    return 'unreadable';
  }
}

export function openAgentReviewSource(userId: string, source: AgentReviewSource): void {
  window.dispatchEvent(new CustomEvent(AGENT_REVIEW_SOURCE_EVENT, { detail: { userId, source } }));
}

export function reviewSourceFromEvent(event: Event, userId?: string): AgentReviewSource | null {
  if (!userId || !(event instanceof CustomEvent)) return null;
  const detail = event.detail as { userId?: unknown; source?: unknown } | null;
  return detail?.userId === userId && isSource(detail.source) ? detail.source : null;
}
