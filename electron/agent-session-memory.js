'use strict';

const { validation } = require('./agent-shared');

function effectiveScope(session, profile) {
  if (session?.memory_mode === 'none' || profile?.memory_scope === 'none') return 'none';
  if (session?.memory_mode === 'own') return 'own';
  return profile?.memory_scope ?? null;
}

function applyMemoryMode(session, profile) {
  if (!session.memory_mode) return profile;
  const scope = effectiveScope(session, profile);
  return scope ? { ...profile, memory_scope: scope } : profile;
}

function blocksLearning(session) {
  return session?.memory_mode === 'read-only' || session?.memory_mode === 'none';
}

function setMemoryMode(session, mode) {
  if (mode === undefined) return;
  if (!['default', 'own', 'read-only', 'none'].includes(mode) || (mode === 'own' && !session.profile?.id))
    throw validation('Alcance de memoria no válido para esta conversación');
  const blocked = blocksLearning(session);
  if (mode === 'default') delete session.memory_mode;
  else session.memory_mode = mode;
  if (blocked === blocksLearning(session)) return;
  const periods = session.memory_exclusions || [];
  session.memory_exclusions = blocked
    ? [...periods.slice(0, -1), [periods.at(-1)?.[0] ?? 0, Date.now()]]
    : [...periods, [Date.now()]];
}

function excludedPeriods(session) {
  return [...(session.incognito_periods || []), ...(session.memory_exclusions || [])];
}

module.exports = { effectiveScope, applyMemoryMode, blocksLearning, setMemoryMode, excludedPeriods };
