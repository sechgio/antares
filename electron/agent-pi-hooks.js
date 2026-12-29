'use strict';

function toolHandler(execute, current) {
  if (!current) return execute;
  return async (...args) => {
    const { content, ...result } = await execute(...args);
    return { ...result, output: content };
  };
}

function compactionHook(compact, current) {
  if (!current) return compact;
  return async (...args) => {
    const result = await compact(...args);
    if (!result) return;
    return result.decline ? { kind: 'decline' } : { kind: 'summary', summary: result.summary };
  };
}

function yieldHook(finish, current) {
  if (!current) return finish;
  return async (...args) => {
    const result = await finish(...args);
    if (result) return { kind: 'continue', ...result };
  };
}

module.exports = { toolHandler, compactionHook, yieldHook };
