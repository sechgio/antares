import { useEffect, useRef } from 'react';
import { agentApi, type AgentMessageStatus } from '../../api/agentApi';
import type { QueuedMessage } from './agentMessageQueueStorage';
import type { SendIntent, SendReceipt } from './agentSendIntent';

function wasAdmitted({ status }: AgentMessageStatus) {
  return status === 'queued' || status === 'placed' || status === 'done' || status === 'unanswered';
}

export async function recoverMessageStatus(session: string, requestId: string) {
  try {
    return await agentApi.agentMessageStatus(session, requestId);
  } catch {
    console.warn('No se pudo consultar el estado del envío. Se conserva para revisar.');
    return null;
  }
}

export async function admitOrRecover({
  session,
  text,
  requestId,
  attachments,
  correction,
  skillId,
  delivery,
}: SendIntent) {
  const files = [...attachments];
  try {
    const response = await (delivery
      ? agentApi.agentMessageSend(session, text, requestId, files, correction, skillId, delivery)
      : correction
        ? agentApi.agentMessageSend(session, text, requestId, files, true)
        : skillId
          ? agentApi.agentMessageSend(session, text, requestId, files, false, skillId)
          : agentApi.agentMessageSend(session, text, requestId, files));
    if (response.accepted) return response;
    throw new Error(correction ? 'No se pudo registrar la indicación' : 'No se pudo registrar el mensaje');
  } catch (error) {
    const receipt = await recoverMessageStatus(session, requestId);
    if (receipt && wasAdmitted(receipt)) return { accepted: true, receipt };
    throw error;
  }
}

export function useRestoreQueuedSends(
  sessionId: string,
  ready: boolean,
  queue: QueuedMessage[],
  update: (apply: (items: QueuedMessage[]) => QueuedMessage[]) => void,
) {
  const restoredQueue = useRef(queue);
  useEffect(() => {
    if (!sessionId || !ready) return;
    let active = true;
    const restored = restoredQueue.current.filter((item) => item.session === sessionId);
    if (!restored.length) return;
    void (async () => {
      for (const item of restored) {
        const status = await recoverMessageStatus(item.session, item.requestId);
        if (!active) return;
        if (!status || status.status === 'finalizing') continue;
        restoredQueue.current = restoredQueue.current.filter((entry) => entry !== item);
        if (wasAdmitted(status)) update((items) => items.filter((entry) => entry !== item));
      }
    })();
    return () => {
      active = false;
    };
  }, [sessionId, ready, update]);
}

export function useSendSettlement(
  receipt: SendReceipt | undefined,
  idle: boolean,
  update: (apply: (items: SendReceipt[]) => SendReceipt[]) => void,
) {
  const session = receipt?.intent.session;
  const requestId =
    receipt?.phase === 'received' && (receipt.status === 'placed' || receipt.status === 'queued')
      ? receipt.intent.requestId
      : undefined;
  useEffect(() => {
    if (!session || !requestId || !idle) return;
    let active = true;
    void recoverMessageStatus(session, requestId).then((receipt) => {
      if (!active || (receipt?.status !== 'done' && receipt?.status !== 'unanswered')) return;
      update((previous) =>
        previous.map((item) =>
          item.phase === 'received' && item.intent.session === session && item.intent.requestId === requestId
            ? { ...item, status: receipt.status }
            : item,
        ),
      );
    });
    return () => {
      active = false;
    };
  }, [session, requestId, idle, update]);
}
