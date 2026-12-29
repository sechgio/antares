'use strict';

const sentNotices = new Map();
const noticeBlocks = (content) => (Array.isArray(content) ? content : [{ type: 'text', text: String(content || '') }]);

function requestNotices(conversationId, redact) {
  return new Map(
    Array.from(sentNotices.get(conversationId) || [], ([id, blocks]) => [
      id,
      blocks.map((block) => ({ ...block, text: redact(block.text) })),
    ]),
  );
}

function applySentNotices(messages, sent, present = new Set()) {
  if (!sent?.size) return messages;
  return messages.map((message) => {
    const blocks = message && message.role === 'toolResult' ? sent.get(message.toolCallId) : undefined;
    if (!blocks) return message;
    present.add(message.toolCallId);
    return { ...message, content: [...noticeBlocks(message.content), ...blocks] };
  });
}

function withSentNotices(conversationId, messages, notify) {
  const sent = sentNotices.get(conversationId) || new Map();
  const present = new Set();
  let next = applySentNotices(messages, sent, present);
  for (const id of sent.keys()) if (!present.has(id)) sent.delete(id);
  const last = messages[messages.length - 1];
  const notified =
    last && last.role === 'toolResult' && last.toolCallId && !present.has(last.toolCallId) ? notify?.(next) : undefined;
  if (notified) {
    sent.set(last.toolCallId, notified[notified.length - 1].content.slice(noticeBlocks(last.content).length));
    next = notified;
  }
  if (sent.size) sentNotices.set(conversationId, sent);
  else sentNotices.delete(conversationId);
  return present.size || notified ? next : messages;
}

const STATUS_NOTICE = 'Si ya tienes la respuesta, entrégala directamente. Si continúas con herramientas, ' +
  'incluye status_set en paralelo con la siguiente acción, incluso si vuelves a leer. ' +
  'Precisa qué vas a comprobar con lo recién descubierto. Usa un gerundio y omite rutas y datos privados.';

async function statusReminder(messages) {
  let index = messages.length - 1;
  while (messages[index]?.role === 'toolResult' && messages[index].toolName === 'status_set') index--;
  const last = messages[index];
  if (last?.role !== 'toolResult' || last.isError || ['task_report', 'ask_user'].includes(last.toolName)) return;
  const { getCurrentTools } = await import('@earendil-works/pi-ai/utils/transcript');
  if (getCurrentTools(messages).some(tool => tool.name === 'status_set')) return STATUS_NOTICE;
}

module.exports = { applySentNotices, requestNotices, withSentNotices, statusReminder, STATUS_NOTICE };
