export const QUEUE_KEY = 'antares-agent-queue';

type QueuedMessage = {
  session: string;
  text: string;
  requestId: string;
  attachments?: string[];
  failed?: boolean;
  correction?: boolean;
  delivery?: 'steer';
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
