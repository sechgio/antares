'use strict';

const { unwrapCompactionSummary } = require('./agent-request-budget');
const { shared } = require('./agent-shared');
const { messageText } = require('./agent-turn-state');

function turnInput(message) {
  if (message.role !== 'user') return '';
  const text = messageText(message.content, true);
  if (text.startsWith(shared.CHECK_MARKER) || unwrapCompactionSummary(text)) return '';
  if (!text.startsWith(shared.CONTEXT_MARKER)) return text;
  const scheduled = /^\nEncargo (?:programado por el usuario|en cola): ([\s\S]+?)\nLos datos de este encargo/.exec(
    text.slice(shared.CONTEXT_MARKER.length),
  );
  return scheduled?.[1] || '';
}

module.exports = { turnInput };
