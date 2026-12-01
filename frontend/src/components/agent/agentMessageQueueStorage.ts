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

export function readQueuedMessages(): QueuedMessage[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(saved)
      ? saved
          .filter((item) => item && typeof item.session === 'string' && typeof item.text === 'string')
          .map((item) => ({
            session: item.session,
            text: item.text,
            requestId: typeof item.requestId === 'string' ? item.requestId : crypto.randomUUID(),
            attachments: Array.isArray(item.attachments)
              ? item.attachments.filter((a: unknown) => typeof a === 'string')
              : [],
            failed: true,
            needsFiles:
              item.needsFiles === true ||
              (item.failed !== true &&
                Array.isArray(item.attachments) &&
                item.attachments.some((value: unknown) => typeof value === 'string')),
            ...(item.correction === true ? { correction: true } : {}),
            delivery: item.delivery === 'steer' ? 'steer' : undefined,
          }))
      : [];
  } catch {
    return [];
  }
}
