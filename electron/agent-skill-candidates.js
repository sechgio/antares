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

function similar(a, b, threshold) {
  let shared = 0;
  for (const key of a) if (b.has(key)) shared++;
  return shared > 0 && shared / (a.size + b.size - shared) >= threshold;
}

function sequences(profile, verified, limits, known) {
  const groups = [];
  for (const run of verified) {
    const keys = signature(run);
    if (!keys.size) continue;
    let group = groups.find((g) => similar(g.keys, keys, limits.similarity));
    if (!group) {
      group = { keys, runs: [] };
      groups.push(group);
    }
    group.runs.push(run);
  }
  const results = [];
  for (const group of groups) {
    const ids = new Set(group.runs.map((r) => r.session_id));
    if (ids.size < limits.sessions) continue;
    const grams = [...group.keys].sort();
    const prior = known.find((k) => k.grams && similar(new Set(k.grams), group.keys, limits.similarity));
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

function detect({ profile, sessions, procedures, runs, known = [] }, limits = skillCrystallize) {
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
    if (!repeated && trials.length < limits.trials) continue;
    const evidence = repeated ? [...matches, ...trials] : trials;
    const ids = new Set(repeated ? applied : []);
    for (const run of evidence) {
      ids.add(run.session_id);
      claimed.add(run.id);
    }
    results.push(candidate(profile, ['procedure', p.id], p.version, ids, evidence, p.id));
  }
  const other = verified.filter((r) => !r.trial && !claimed.has(r.id));
  results.push(...sequences(profile, other, limits, known));
  return results.filter((item) => novel(item, known, limits));
}
module.exports = { detect, eligible, corrections, skillHint };

function corrections(entries, link, session_id) {
  const { turnInput } = require('./agent-turn-input');
  const { userCondition } = require('./agent-work-context');
  const calls = new Map();
  const result = [];
  let active = false;
  for (const entry of entries) {
    const m = entry.model?.[0];
    if (!m || m.timestamp < link.approved_at) continue;
    if (entry.kind === 'pi.assistant' && Array.isArray(m.content)) {
      for (const block of m.content) if (block.name === 'skills_read') calls.set(block.id, block.arguments?.skill_id);
    }
    if (entry.kind === 'pi.tool-result' && m.toolName === 'skills_read')
      active = !m.isError && calls.get(m.toolCallId) === link.id;
    if (entry.kind !== 'pi.user' || !active) continue;
    const text = turnInput(m);
    if (!userCondition(text, false)) {
      active = false;
      continue;
    }
    result.push({ session_id, message_id: entry.id, id: hash('sha256', session_id + ':' + entry.id), at: m.timestamp });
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
