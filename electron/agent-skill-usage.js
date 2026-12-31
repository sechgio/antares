'use strict';
const { emit } = require('./agent-cache-telemetry');
const { shared, ctx, sessions, profiles } = require('./agent-shared');

function read(turn, id, page) {
  const link = turn.skillLinks?.find((s) => s.id === id);
  if (!id || (!link && !page?.id)) return;
  turn.usedSkills ??= new Map();
  turn.usedSkills.set(id, link?.baseline);
  if (page?.revision_id && page.id === id && page.file_path === 'SKILL.md') {
    (turn.skillVersions ??= new Map()).set(id, { id, hash: page.revision_id, number: page.approval_number });
  }
}

function answer(turn, message) {
  turn.skillTokens = (turn.skillTokens || 0) + (Number(message.usage?.totalTokens) || 0);
}

function annotate(turn, message) {
  if (!turn.skillVersions?.size || !message.outcome) return;
  message.skillUses = [...turn.skillVersions.values()];
  if (turn.usedSkills.size === 1 && turn.skillTokens > 0) message.skillTokens = turn.skillTokens;
}

function finish(turn) {
  if (!turn?.usedSkills) return;
  const tokens = turn.skillTokens;
  for (const [skill_id, baseline] of turn.usedSkills) {
    const measured = turn.usedSkills.size === 1 && baseline > 0 && tokens > 0;
    const version = turn.skillVersions?.get(skill_id)?.number;
    if (!version && baseline === undefined) continue;
    emit('agent.skill_use', { skill_id, tokens, ...(version && { version }), ...(measured && { baseline, saved: baseline - tokens }) });
  }
  turn.usedSkills.clear();
}

async function record(state, entry, correction) {
  const session = (await sessions())[shared.convToSession.get(entry.conversationId)];
  const profile = session?.profile?.id && (await profiles())[session.profile.id];
  if (!require('./agent-memory-trace').allowsMemory(session, profile) || session.profile?.portable ||
      session.incognito_periods?.length) return;
  const message = entry.model[0];
  let uses = message.skillUses;
  if (correction) {
    const conv = await state.harness.conversation(entry.conversationId, ctx());
    const { items } = await conv.entries({ maxEntryId: entry.id }, 100, undefined, ctx());
    const signal = require('./agent-skill-candidates').corrections(items.slice().reverse(), { approved_at: 0 }, session.id).at(-1);
    if (signal?.message_id !== entry.id) return;
    const use = items.find(e => e.model?.[0]?.skillUses)?.model[0].skillUses.find(s => s.id === signal.skill);
    if (!use) return;
    uses = [use];
  }
  await state.harness.commit(async tx => {
    const doc = await tx.doc(state.SkillUsageDoc);
    doc.sessions ??= {};
    doc.sessions[session.id] = true;
    for (const { id, number, hash } of uses) {
      if (!/^[a-f0-9]{24}$/.test(id) || !Number.isSafeInteger(number) || !/^[a-f0-9]{64}$/.test(hash)) continue;
      const key = id + ':' + number + ':' + hash;
      doc.stats[key] ??= { uses: 0, successes: 0, corrections: 0, tokens: 0, measured: 0 };
      const row = doc.stats[key];
      if (correction) row.corrections++;
      else {
        row.uses++;
        if (message.outcome === 'exito') row.successes++;
        if (message.skillTokens > 0) {
          row.tokens += message.skillTokens;
          row.measured++;
        }
      }
    }
  }, ctx());
}

function observe(entry) {
  const message = entry.model?.[0];
  const correction = entry.kind === 'pi.user' && message &&
    !!require('./agent-work-context').userCondition(require('./agent-turn-input').turnInput(message), false);
  if (!correction && !(entry.kind === 'pi.assistant' && message?.skillUses?.length)) return;
  const state = shared.state;
  state.skillWrites = Promise.resolve(state.skillWrites).then(() => record(state, entry, correction))
    .catch(err => console.warn('No se pudieron guardar las métricas de la habilidad.', err?.name));
}

async function metrics(id, versions) {
  const state = await require('./agent-runtime').open();
  await state.skillWrites;
  const doc = await state.harness.snapshot(state.SkillUsageDoc, ctx());
  return versions.map(version => {
    const key = id + ':' + version.number + ':' + version.hash;
    const stats = doc?.stats[key] ?? { uses: 0, successes: 0, corrections: 0, tokens: 0, measured: 0 };
    return { ...version, metrics: stats };
  });
}

module.exports = { read, answer, annotate, finish, observe, metrics };
