'use strict';
const { hash } = require('node:crypto');
const { skillCrystallize } = require('../shared/agent-context.json');

function eligible(session, profile) {
  return (
    session?.profile?.id === profile &&
    !session.profile.portable &&
    !session.deleted &&
    !session.incognito &&
    !session.incognito_periods?.length &&
    !session.delegation
  );
}

function candidate(profile, key, version, sessions, runs, procedure) {
  return {
    key: hash('sha256', JSON.stringify([profile, key])),
    profile,
    version,
    procedure,
    sessions: [...sessions],
    runs: runs.map((r) => r.id),
    frequency: Math.max(sessions.size, runs.length),
    last: Math.max(...runs.map((r) => r.verified_at)),
  };
}

function signature(run) {
  const tools = run.tools || [];
  if (tools.length < 2) return new Set();
  return new Set([
    ...tools.slice(1).map((name, i) => tools[i] + '>' + name),
    ...(run.types || []).map((t) => 'artifact:' + t),
  ]);
}

function similarity(a, b) {
  let shared = 0;
  for (const key of a) if (b.has(key)) shared++;
  return shared ? shared / (a.size + b.size - shared) : 0;
}

function sequences(profile, verified, limits, known, skipped) {
  const groups = [];
  for (const run of verified) {
    const keys = signature(run);
    if (!keys.size) continue;
    let group = groups.find((g) => similarity(g.keys, keys) >= limits.similarity);
    if (!group) {
      group = { keys, runs: [] };
      groups.push(group);
    }
    group.runs.push(run);
  }
  const results = [];
  for (const group of groups) {
    const ids = new Set(group.runs.map((r) => r.session_id));
    if (ids.size < limits.sessions) {
      const best = groups.reduce((max, other) => other === group ? max : Math.max(max, similarity(group.keys, other.keys)), 0);
      if (group.runs.length > 1 || best > 0) skipped?.({
        source: 'sequence', sessions: ids.size, verified: group.runs.length, similarity: best,
        reasons: [best > 0 ? 'parecido_insuficiente' : 'pocas_sesiones'],
      });
      continue;
    }
    const grams = [...group.keys].sort();
    const prior = known.find((k) => k.grams && similarity(new Set(k.grams), group.keys) >= limits.similarity);
    const row = candidate(profile, ['sequence', grams], 1, ids, group.runs);
    results.push({ ...row, grams, key: prior?.key || row.key });
  }
  return results;
}

function novel(item, known, limits) {
  const old = known.find((row) => row.key === item.key);
  if (!old) return true;
  if (old.status === 'pending') return false;
  if (old.version !== item.version) return true;
  if (old.status === 'approved') return false;
  return item.runs.filter((id) => !old.runs.includes(id)).length >= limits.newEvidence;
}

function matchesProcedure(procedure, run) {
  if (!Array.isArray(procedure.steps) || !procedure.steps.length) return true;
  return procedure.steps.every((step) => run.tools?.includes(step.tool));
}

function detect({ profile, sessions, procedures, runs, known = [], skipped }, limits = skillCrystallize) {
  const allowed = new Set(sessions.filter((s) => eligible(s, profile)).map((s) => s.id));
  const verified = [
    ...new Map(
      runs
        .filter((r) => r.id && allowed.has(r.session_id) && r.status === 'delivered' && !r.noop && r.verified_at)
        .map((r) => [r.id, r]),
    ).values(),
  ];
  const results = [];
  const claimed = new Set();
  for (const p of procedures) {
    const applied = new Set(p.applied.filter((id) => allowed.has(id)));
    const trials = verified.filter(
      (r) => r.trial?.id === p.id && r.trial.version === p.version && !r.trial.routine_sample,
    );
    const matches = verified.filter((r) => applied.has(r.session_id) && !r.trial && matchesProcedure(p, r));
    const verifiedUses = matches.length + trials.filter((r) => applied.has(r.session_id)).length;
    const repeated = applied.size >= limits.sessions && verifiedUses >= limits.verified;
    if (!repeated && trials.length < limits.trials) {
      if (applied.size > 1) {
        const reasons = [];
        if (applied.size < limits.sessions) reasons.push('pocas_sesiones');
        if (verifiedUses < limits.verified) reasons.push('sin_verificacion');
        skipped?.({ source: 'procedure', sessions: applied.size, verified: verifiedUses, reasons });
      }
      continue;
    }
    const evidence = repeated ? [...matches, ...trials] : trials;
    const ids = new Set(repeated ? applied : []);
    for (const run of evidence) {
      ids.add(run.session_id);
      claimed.add(run.id);
    }
    results.push(candidate(profile, ['procedure', p.id], p.version, ids, evidence, p.id));
  }
  const other = verified.filter((r) => !r.trial && !claimed.has(r.id));
  results.push(...sequences(profile, other, limits, known, skipped));
  return results.filter((item) => novel(item, known, limits));
}
module.exports = { detect, eligible, corrections, reviewSignals, skillHint };

function corrections(entries, link, session_id) {
  return reviewSignals(entries, link, session_id).filter(note => !note.failure && !note.assessments);
}

function reviewSignals(entries, link, session_id) {
  const { turnInput } = require('./agent-turn-input');
  const { userCondition } = require('./agent-work-context');
  const calls = new Map();
  const result = [];
  let active;
  let executing;
  for (const entry of entries) {
    const m = entry.model?.[0];
    if (!m || m.timestamp < link.approved_at) continue;
    const note = (skill, fields = {}) => result.push({
      session_id, message_id: entry.id, skill, id: hash('sha256', session_id + ':' + entry.id),
      at: m.timestamp, ...fields,
    });
    if (entry.kind === 'pi.assistant') {
      if (Array.isArray(m.content)) {
        for (const block of m.content) if (block.name === 'skills_read') calls.set(block.id, block.arguments?.skill_id);
      }
      for (const check of m.assessments || []) {
        if (check.skill && (!link.id || check.skill === link.id) && check.verdict === 'no cumple')
          note(check.skill, { assessments: [check] });
      }
      if (m.outcome || m.stopReason === 'stop') executing = false;
    }
    if (entry.kind === 'pi.tool-result' && m.toolName === 'skills_read') {
      const id = calls.get(m.toolCallId);
      active = !m.isError && (!link.id || id === link.id) && id;
      executing = active;
    } else if (entry.kind === 'pi.tool-result' && executing && m.isError) {
      note(active, { failure: true, tools: [m.toolName] });
    }
    if (entry.kind !== 'pi.user' || !active) continue;
    const text = turnInput(m);
    if (!text) continue;
    executing = false;
    if (!userCondition(text, false)) {
      active = false;
      continue;
    }
    if (require('./agent-ledger').correctionScope(text) !== 'turn') note(active);
  }
  return result;
}

function skillHint(input, links) {
  const { identifiers, termIndex } = require('./agent-session-history');
  const { normal } = require('./agent-tool-registry');
  const terms = identifiers(input);
  const words = [
    ...new Set(
      normal(input)
        .split(/\s+/)
        .filter((w) => w.length >= 5),
    ),
  ];
  const matches = links.filter((link) => {
    const text = normal(link.description);
    return (
      [...terms.keys()].some((t) => termIndex(text, t) >= 0) || words.filter((w) => termIndex(text, w) >= 0).length >= 2
    );
  });
  if (!matches.length) return '';
  return (
    'Habilidades aprobadas que pueden servir. Consulta skills_read sin ampliar permisos. ' +
    JSON.stringify(matches.slice(0, 3).map((s) => ({ skill_id: s.id, name: s.name })))
  );
}
