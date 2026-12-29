'use strict';
const { emit } = require('./agent-cache-telemetry');

function read(turn, id) {
  const link = turn.skillLinks?.find((s) => s.id === id);
  if (!link) return;
  turn.usedSkills ??= new Map();
  turn.usedSkills.set(id, link.baseline);
}

function answer(turn, message) {
  if (turn.skillLinks?.length) turn.skillTokens = (turn.skillTokens || 0) + (Number(message.usage?.totalTokens) || 0);
}

function finish(turn) {
  if (!turn?.usedSkills) return;
  const tokens = turn.skillTokens;
  for (const [skill_id, baseline] of turn.usedSkills) {
    const measured = turn.usedSkills.size === 1 && baseline > 0 && tokens > 0;
    emit('agent.skill_use', { skill_id, tokens, ...(measured && { baseline, saved: baseline - tokens }) });
  }
  turn.usedSkills.clear();
}
module.exports = { read, answer, finish };
