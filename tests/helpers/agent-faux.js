'use strict';

const CONTEXT_ANSWERS = {
  agent_internal_provider: () => ({ style: 'openai_chat', base_url: 'http://unused', api_key: 'test' }),
  agent_internal_approvals_pending: () => ({ approvals: [] }),
  agent_internal_memory_context: () => ({ context: '' }),
  agent_internal_mentions: () => ({ modules: [], unknown: [], ambiguous: [], context: '' }),
  agent_internal_artifacts: () => ({ artifacts: [], questions: [], context: {} }),
  agent_internal_activity: () => ({ attention: {} }),
};

function contextAnswer(method) {
  const answer = CONTEXT_ANSWERS[method];
  if (!answer) throw new Error(`Puente inesperado: ${method}`);
  return answer();
}

async function until(check, timeout = 40000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('La espera no terminó a tiempo');
}

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : (content || [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n');

function lastUser(context) {
  const users = (context.messages || []).filter((message) => message.role === 'user');
  return users.length ? textOf(users[users.length - 1].content) : '';
}

function callCount(context, name) {
  return (context.messages || []).flatMap((message) =>
    message.role === 'assistant'
      ? (message.content || []).filter((block) => block.type === 'toolCall' && block.name === name)
      : [],
  ).length;
}

module.exports = { contextAnswer, until, textOf, lastUser, callCount };
