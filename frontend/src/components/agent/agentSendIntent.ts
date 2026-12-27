import type { useAgentTranscript } from './useAgentTranscript';
import type { AgentMessageStatus } from '../../api/agentApi';

type OptimisticTranscript = Pick<ReturnType<typeof useAgentTranscript>, 'showOptimistic' | 'dropOptimistic'>;

export type SendIntent = Readonly<{
  session: string;
  text: string;
  requestId: string;
  attachments: readonly string[];
  correction: boolean;
  delivery?: 'steer';
  skillId?: string;
}>;

export type SendReceipt = { intent: SendIntent } & (
  | { phase: 'sending' }
  | { phase: 'received'; status?: AgentMessageStatus['status'] }
  | { phase: 'unconfirmed'; reason: string }
);

function newRequestId(): string {
  return crypto.randomUUID();
}
export function startOptimisticDraft(
  session: string,
  defer: boolean,
  content: string,
  show: OptimisticTranscript['showOptimistic'],
) {
  if (session || defer) return undefined;
  const requestId = newRequestId();
  show('', requestId, content);
  return requestId;
}

export function clearOptimisticDraft(requestId: string | undefined, drop: OptimisticTranscript['dropOptimistic']) {
  if (requestId) drop(requestId, '');
}

export function chooseRequestId(previous: SendReceipt | undefined, firstRequestId?: string): string {
  return previous?.intent.requestId ?? firstRequestId ?? newRequestId();
}

export function draftActions(text: string, attachmentCount: number, session: string, attaching: boolean, sending: boolean) {
  return {
    canSendDraft: Boolean(text.trim() || attachmentCount) && (Boolean(session) || !attaching),
    canAttach: Boolean(session) || !sending,
  };
}
