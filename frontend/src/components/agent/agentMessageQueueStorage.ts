import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../utils/errors';
import type { useToast } from '../../hooks/useToast';
import type { SendIntent } from './agentSendIntent';

export const QUEUE_KEY = 'antares-agent-queue';

export type QueuedMessage = {
  session: string;
  text: string;
  requestId: string;
  attachments?: string[];
  failed?: boolean;
  correction?: boolean;
  delivery?: 'steer';
  skillId?: string;
  needsFiles?: boolean;
};

function restoreMessage(item: Partial<QueuedMessage>): QueuedMessage {
  if (typeof item?.session !== 'string' || typeof item.text !== 'string') {
    throw new Error('Mensaje pendiente inválido.');
  }
  const attachments = item.attachments === undefined ? [] : item.attachments;
  if (!Array.isArray(attachments) || attachments.some((file) => typeof file !== 'string')) {
    throw new Error('Adjuntos de mensaje pendiente inválidos.');
  }
  return {
    session: item.session,
    text: item.text,
    requestId: typeof item.requestId === 'string' ? item.requestId : crypto.randomUUID(),
    attachments,
    failed: true,
    needsFiles: item.needsFiles === true || (item.failed !== true && attachments.length > 0),
    ...(item.correction === true ? { correction: true } : {}),
    delivery: item.delivery === 'steer' ? 'steer' : undefined,
    ...(typeof item.skillId === 'string' ? { skillId: item.skillId } : {}),
  };
}

export function readQueuedMessages(): QueuedMessage[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (raw === null) return [];
    const saved: unknown = JSON.parse(raw);
    if (!Array.isArray(saved)) throw new Error('Formato de cola desconocido.');
    return saved.map(restoreMessage);
  } catch {
    throw new Error('No se pudo recuperar la cola de mensajes. Se conserva la copia original.');
  }
}

export function writeQueuedMessages(messages: QueuedMessage[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(messages));
}

export function savePendingSend(queue: QueuedMessage[], intent: SendIntent) {
  const existing = queue.some((item) => item.session === intent.session && item.requestId === intent.requestId);
  const next = existing ? queue : [...queue, { ...intent, attachments: [...intent.attachments], failed: true }];
  writeQueuedMessages(next);
  return next;
}

export function useMessageQueueStorage(addToast: ReturnType<typeof useToast>['addToast']) {
  const [queued, setQueueState] = useState(readQueuedMessages);
  const queueRef = useRef(queued);
  const setQueued = useCallback((update: (previous: QueuedMessage[]) => QueuedMessage[]) => {
    const next = update(queueRef.current);
    if (next === queueRef.current) return;
    queueRef.current = next;
    setQueueState(next);
  }, []);
  useEffect(() => {
    try {
      writeQueuedMessages(queueRef.current);
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo guardar la cola de mensajes'), type: 'error' });
    }
  }, [queued, addToast]);
  return { queued, queueRef, setQueued };
}
