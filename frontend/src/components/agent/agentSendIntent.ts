import type { useAgentTranscript } from './useAgentTranscript';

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
  | { phase: 'sending' | 'received' }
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
