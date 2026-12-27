'use strict';

function textOf(content) {
  return typeof content === 'string'
    ? content
    : (content || [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n');
}

function lastUser(context) {
  const users = (context.messages || []).filter((message) => message.role === 'user');
  return users.length ? textOf(users.at(-1).content) : '';
}

function callCount(context, name) {
  return (context.messages || []).flatMap((message) =>
    message.role === 'assistant'
      ? (message.content || []).filter((block) => block.type === 'toolCall' && block.name === name)
      : [],
  ).length;
}

function allText(context) {
  return JSON.stringify((context.messages || []).map((message) => message.content));
}

function turnCalls(context) {
  const list = context.messages || [];
  let start = -1;
  list.forEach((message, index) => {
    if (message.role === 'user' && JSON.stringify(message.content).includes('Te toca hablar')) start = index;
  });
  return callCount({ messages: list.slice(start + 1) }, 'agent_room');
}

module.exports = { textOf, lastUser, callCount, allText, turnCalls };
