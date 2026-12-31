'use strict';

const { bridge, conversation, ctx, requireSession, shared } = require('./agent-shared');
const { canLearn } = require('./agent-memory-trace');
const { excludedPeriods } = require('./agent-session-memory');
const { sessionProfile } = require('./agent-tool-registry');
const { correctionScope, formatRequest, clean } = require('./agent-ledger');
const { turnInput } = require('./agent-turn-input');

async function turnFeedback(session, input) {
  if (!input || input.length > 500 || input.startsWith(shared.CONTEXT_MARKER)) return;
  const text = input.trim();
  const scope = correctionScope(text);
  const target = formatRequest(text);
  if ((!scope && !target) || scope === 'turn' || clean(text) !== text) return;
  const conv = await conversation(session.id);
  const { items } = await conv.entries({}, 100, undefined, ctx());
  const entries = items.filter((entry) => entry.model?.[0]);
  const index = entries.findIndex((entry) => entry.kind === 'pi.user' && turnInput(entry.model[0]) === input);
  if (index < 0) return;
  const current = entries[index];
  const at = current.model[0].timestamp;
  const privateAt = (time) =>
    excludedPeriods(session).some(([start, end]) => !time || (time >= start && time <= (end ?? Infinity)));
  if (privateAt(at)) return;
  const recent = entries.slice(index).filter((entry) => !privateAt(entry.model[0].timestamp));
  const signal = { text, message_id: current.id, scope: scope || 'format' };
  if (target) {
    const previous = recent.slice(1).find((entry) => entry.kind === 'pi.user');
    if (!previous || !at || session.incognito_periods?.length) return;
    return { ...signal, target, at, since: previous.model[0].timestamp };
  }
  const { corrections } = require('./agent-skill-candidates');
  const latest = corrections(recent.reverse(), { approved_at: 0 }, session.id).at(-1);
  if (latest?.message_id === current.id && latest.skill) signal.skill = latest.skill;
  return signal;
}

async function feedback({ session_id, id, action }) {
  const session = await requireSession(session_id);
  const profile = await sessionProfile(session);
  if (!canLearn(session, profile)) return { cards: [] };
  const result = await bridge('agent_internal_memory_feedback', {
    session_id,
    profile_id: session.profile?.id ?? null,
    ...(action && { id, action }),
  });
  const current = await requireSession(session_id);
  if (!canLearn(current, await sessionProfile(current)) || session.profile?.id !== current.profile?.id)
    return { cards: [] };
  if (result.retire_message) {
    const { WorkDoc, harness } = shared.state;
    await harness.commit(async (tx) => {
      require('./agent-ledger').retireCorrection(await tx.doc(WorkDoc), current, result.retire_message);
    }, ctx());
  }
  return { cards: result.cards };
}

module.exports = { feedback, turnFeedback };
