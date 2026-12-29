'use strict';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('\n');
}

function readArguments(messages, index) {
  const previous = messages[index - 1];
  if (previous?.role !== 'assistant' || !Array.isArray(previous.content)) return;
  const calls = previous.content.filter((block) => block.type === 'toolCall');
  const call = calls[0];
  if (
    calls.length === 1 &&
    call.id === messages[index].toolCallId &&
    call.name === messages[index].toolName &&
    call.arguments?.path
  )
    return JSON.stringify(call.arguments);
}

function deduplicateFileReads(messages, preservePrefix = false) {
  const seen = new Map([
    ['fs_read', new Map()],
    ['file_read', new Map()],
  ]);
  let next = messages;
  for (let index = messages.length - 1; index >= 0; index--) {
    const result = messages[index];
    if (result.role !== 'toolResult' || result.isError || !seen.has(result.toolName)) continue;
    if (Array.isArray(result.content) && result.content.some((block) => block.type !== 'text')) continue;
    const text = textOf(result.content);
    if (text.length <= 160) continue;
    const reads = seen.get(result.toolName);
    const later = reads.get(text);
    reads.set(text, index);
    if (later === undefined) continue;
    const args =
      preservePrefix && later === index + 2 && next[later] === messages[later] && readArguments(messages, index);
    const keepEarlier = args && args === readArguments(messages, later);
    const omitted = keepEarlier ? later : index;
    const marker = keepEarlier
      ? '[Lectura idéntica al resultado anterior de este archivo]'
      : '[Lectura idéntica omitida]';
    if (next === messages) next = messages.slice();
    next[omitted] = { ...messages[omitted], content: [{ type: 'text', text: marker }] };
  }
  return next;
}

module.exports = { textOf, deduplicateFileReads };
