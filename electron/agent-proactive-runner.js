'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { shared, ctx, validation } = require('./agent-shared');
const { resolveTimezone, transition, scheduledResult, recordRun } = require('./agent-task-utils');
const {
  CHECKIN_PROMPT,
  DEFAULT_DAILY_TURNS,
  delivery,
  localTime,
  next,
  parseOutput,
  reserveTurn,
  routineBrief,
  routineFailure,
} = require('./agent-proactive');

const CHECKIN_MAX_TOKENS = 320;
const POLL_MS = 30_000;
const MAX_NOTICES = 100;
const MAX_PER_CHAT = 20;
let running;
let controller;
let nextPoll = 0;

function checkinOutcome(message) {
  const { sanitizeProviderError } = require('./agent-provider-registry');
  const { promotable } = require('./agent-compaction');
  const text = (message.content || [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  if (sanitizeProviderError(text) !== text) return null;
  const result = parseOutput(text);
  if (!result || result.kind === 'nothing') return result;
  const lines = result.kind === 'ideas' ? result.ideas : [result.text];
  return lines.every((line) => promotable(line, 500)) ? result : null;
}

function fingerprint(signals) {
  return createHash('sha256').update(JSON.stringify(signals)).digest('hex');
}

async function runCheckin(state, { profile, session, signals, seen }, { now, signal, claimTurn, remember }) {
  const providerRegistry = require('./agent-provider-registry');
  const agentLoop = require('./agent-loop');
  const toolRegistry = require('./agent-tool-registry');
  const { promotable } = require('./agent-compaction');
  const safeSignals = signals.filter((text) => promotable(text, 500) && providerRegistry.sanitizeProviderError(text) === text);
  const print = fingerprint(safeSignals);
  if (!safeSignals.length || print === seen) return { kind: 'nothing' };
  const ref = profile.internal_model || profile.model || { provider: session.provider, model: session.model };
  const data = agentLoop.toolOutputBlock('estado_local', JSON.stringify(safeSignals));
  const budget = await toolRegistry.unattendedBudget(profile);
  const estimate = Math.ceil((CHECKIN_PROMPT.length + data.length) / 4) + CHECKIN_MAX_TOKENS;
  if (budget.exhausted || budget.used + estimate > budget.limit) return null;
  await providerRegistry.ensureProvider(ref.provider, ref.model);
  const model = state.models.getModel(ref.provider, ref.model);
  if (!model || signal?.aborted || !(await claimTurn())) return null;
  const message = await state.models.completeSimple(
    model,
    {
      messages: [
        { role: 'system', content: CHECKIN_PROMPT, timestamp: now },
        { role: 'user', content: [{ type: 'text', text: data }], timestamp: now },
      ],
    },
    { cacheRetention: 'none', maxTokens: CHECKIN_MAX_TOKENS, signal },
  );
  await toolRegistry.recordProfileUsage({ profile: { id: profile.id }, ...ref }, message);
  if (message.stopReason !== 'stop' || signal?.aborted) return null;
  await remember?.(print);
  return checkinOutcome(message);
}

function notify(sessionId, attention = true) {
  require('./agent-projection').emitChanged({ session_id: sessionId, proactive: true, attention });
}

function entriesFor(entries, sessionId) {
  return (entries || []).filter((entry) => entry.session_id === sessionId);
}

function ideaOrQuestion(doc, sessionId, now, text, question) {
  const id = randomUUID();
  const task = {
    id,
    session_id: sessionId,
    due_at: now,
    interval_ms: 0,
    status: 'needs_input',
    created_at: now,
    updated_at: now,
    runs: [],
    content: text,
    ...(question ? { question } : { proactive_idea: 'pending' }),
  };
  if (question) recordRun(task, { at: now, due_at: now, status: 'needs_input', silent: false });
  doc.tasks[id] = task;
}

function appendNotice(ledger, entry) {
  const inbox = ledger.inbox || [];
  if (
    entry.kind === 'update' &&
    inbox.some(
      (notice) =>
        notice.session_id === entry.session_id &&
        notice.text === entry.text &&
        notice.kind === entry.kind &&
        entry.at - notice.at < 86_400_000,
    )
  )
    return false;
  ledger.inbox = [...inbox, { ...entry, id: randomUUID() }].slice(-MAX_NOTICES);
  return true;
}

function publish(doc, sessionId, entry) {
  if (entry.kind !== 'idea') return appendNotice(doc.proactive, entry);
  const ideas = Object.values(doc.tasks).filter((task) => task.proactive_idea && task.session_id === sessionId);
  const duplicate = ideas.some(
    (task) =>
      task.content === entry.text && (task.proactive_idea === 'pending' || entry.at - task.created_at < 86_400_000),
  );
  if (duplicate || ideas.filter((task) => task.proactive_idea === 'pending').length >= MAX_PER_CHAT) return false;
  ideaOrQuestion(doc, sessionId, entry.at, entry.text);
  return true;
}

function routeEntries(doc, target, now, outcome) {
  const channel = delivery(target.settings, now.time, outcome);
  if (!channel) return false;
  if (outcome.kind === 'needs_input') {
    const pending = Object.values(doc.tasks).some(
      (task) => task.session_id === target.sessionId && task.status === 'needs_input' && task.question === outcome.text,
    );
    if (pending) return false;
    const title = ['Revisión proactiva', ...target.signals.slice(0, 3)].join('\n').slice(0, 500);
    ideaOrQuestion(doc, target.sessionId, now.at, title, outcome.text);
    return true;
  }
  const items =
    outcome.kind === 'ideas'
      ? outcome.ideas.map((text) => ({ kind: 'idea', text }))
      : [{ kind: outcome.kind, text: outcome.text }];
  let visible = false;
  for (const item of items) {
    const entry = { ...item, session_id: target.sessionId, at: now.at };
    if (channel === 'brief') {
      doc.proactive.deferred ||= [];
      const deferred = doc.proactive.deferred;
      const own = entriesFor(deferred, target.sessionId);
      if (own.length < MAX_PER_CHAT && !own.some((old) => old.kind === entry.kind && old.text === entry.text)) {
        deferred.push(entry);
      }
    } else if (publish(doc, target.sessionId, entry)) visible = true;
  }
  return visible;
}

function dailyActivity(task, now) {
  const label = require('./agent-task-utils').quoted(task.content, 140);
  const lines = [];
  if (['blocked', 'uncertain', 'needs_input'].includes(task.status) || (task.paused && task.last_error))
    lines.push('Espera tu decisión · ' + label);
  const recent = (task.runs ?? []).filter((run) => run.at <= now.at && run.at > now.at - 86400000);
  if (!recent.length) return lines;
  const done = recent.filter((run) => run.status === 'delivered' && !run.noop && run.evidence?.status !== 'unverified');
  lines.push((recent.length === 1 ? 'Una ejecución' : recent.length + ' ejecuciones') + ' · ' + label);
  if (done.length && task.status !== 'to_verify') lines.push('Terminó · ' + label);
  return lines;
}

function summarize(tasks, now, timezone, includeToday) {
  const { quoted } = require('./agent-task-utils');
  const { promotable } = require('./agent-compaction');
  const { sanitizeProviderError } = require('./agent-provider-registry');
  return tasks
    .filter(
      (task) =>
        (!task.proactive_idea || task.proactive_idea === 'accepted') &&
        promotable(task.content, 12_000) &&
        sanitizeProviderError(task.content) === task.content,
    )
    .flatMap((task) => {
      if (includeToday) return dailyActivity(task, now).concat(agenda(task));
      return agenda(task);
    })
    .slice(0, 12);

  function agenda(task) {
    if (task.status === 'to_verify') return [`Por verificar: ${quoted(task.content, 180)}`];
    if (task.status !== 'pending' || !task.due_at || task.paused) return [];
    if (task.due_at > now.at && (!includeToday || localTime(task.due_at, timezone).day !== now.day)) return [];
    return [`${task.due_at <= now.at ? 'Vencido' : 'Programado para hoy'}: ${quoted(task.content, 180)}`];
  }
}

function targetsFor(sessions, profiles, doc, now, timezone) {
  const latest = new Set();
  return Object.values(sessions)
    .filter((session) => !session.deleted && !session.incognito && !session.delegation && !session.profile?.portable)
    .sort((a, b) => b.updated_at - a.updated_at)
    .flatMap((session) => {
      const profile = profiles[session.profile?.id];
      const settings = profile?.proactive;
      if (!settings || settings.level === 'off') return [];
      const tasks = Object.values(doc.tasks).filter(
        (task) => (task.target_session_id || task.session_id) === session.id,
      );
      const checkin = !latest.has(profile.id);
      latest.add(profile.id);
      const routine = routineBrief(tasks, now, settings.brief_at, timezone);
      const signals = summarize(tasks, now, timezone, false);
      const agenda = summarize(tasks, now, timezone, true);
      return [
        {
          profile,
          session,
          tasks,
          signals,
          agenda,
          settings,
          checkin,
          profileId: profile.id,
          sessionId: session.id,
          since: Math.max(session.created_at, profile.proactive_since ?? profile.created_at),
          briefPending: routine.pending,
        },
      ];
    });
}

async function liveTarget(tx, state, target) {
  const profile = (await tx.doc(state.ProfilesDoc)).profiles[target.profileId];
  const session = (await tx.doc(state.SessionsDoc)).sessions[target.sessionId];
  return Boolean(
    profile?.proactive &&
    profile.updated_at === target.profile.updated_at &&
    session &&
    !session.deleted &&
    !session.incognito &&
    session.profile?.id === target.profileId,
  );
}

function sendBrief(doc, target, now) {
  const ledger = doc.proactive;
  ledger.briefs ||= {};
  const briefs = ledger.briefs;
  if (briefs[target.sessionId] === now.day) return false;
  briefs[target.sessionId] = now.day;
  const entries = entriesFor(ledger.deferred, target.sessionId);
  ledger.deferred = (ledger.deferred || []).filter((entry) => entry.session_id !== target.sessionId);
  let published = false;
  for (const idea of entries.filter((entry) => entry.kind === 'idea')) {
    published = publish(doc, target.sessionId, idea) || published;
  }
  const lines = entries.filter((entry) => entry.kind !== 'idea').map((entry) => entry.text);
  const routine = doc.tasks[target.routineId];
  if (!routine) lines.push(...target.agenda);
  if (!lines.length) return published;
  const text = [...new Set(lines)].map((line) => `• ${line}`).join('\n');
  if (routine) {
    routine.proactive_summary = text;
    routine.updated_at = now.at;
  } else appendNotice(ledger, { session_id: target.sessionId, kind: 'brief', at: now.at, text });
  return true;
}

async function collectFailures(state, targets, now) {
  const { quoted } = require('./agent-task-utils');
  const { promotable } = require('./agent-compaction');
  const { sanitizeProviderError } = require('./agent-provider-registry');
  for (const target of targets) {
    const routines = target.tasks.filter((task) => task.calendar || task.interval_ms > 0 || task.trigger);
    if (!routines.length) continue;
    const visible = await state.harness.commit(async (tx) => {
      if (!(await liveTarget(tx, state, target))) return false;
      const doc = await tx.doc(state.TasksDoc);
      doc.proactive ||= {};
      doc.proactive.failures ||= {};
      const { failures } = doc.proactive;
      let changed = false;
      for (const { id } of routines) {
        const current = doc.tasks[id];
        const last = routineFailure(current?.runs, failures[id]);
        if (!last || current.status === 'cancelled') continue;
        failures[id] = last.at;
        const safe = promotable(current.content, 12_000) && sanitizeProviderError(current.content) === current.content;
        const text = safe
          ? `Una rutina necesita atención: ${quoted(current.content, 140)}`
          : 'Una rutina necesita atención';
        changed = routeEntries(doc, target, now, { kind: 'failure', text }) || changed;
      }
      return changed;
    }, ctx());
    if (visible) notify(target.sessionId);
  }
}

async function reserveCheckin(state, target, now) {
  return state.harness.commit(async (tx) => {
    if (!(await liveTarget(tx, state, target))) return false;
    const doc = await tx.doc(state.TasksDoc);
    const settings = await tx.doc(state.SettingsDoc);
    const reservation = reserveTurn(
      {
        ...doc.proactive,
        limit: settings.proactive_daily_turns ?? DEFAULT_DAILY_TURNS,
      },
      now,
      target.profileId,
    );
    if (!reservation) return false;
    doc.proactive = reservation;
    return true;
  }, ctx());
}

async function rememberSignals(state, target, print) {
  await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    doc.proactive ||= {};
    doc.proactive.seen = { ...doc.proactive.seen, [target.sessionId]: print };
  }, ctx());
}

async function completePass(state, action, signal, now, timezone) {
  const { target } = action;
  if (signal?.aborted) return;
  const visible = await state.harness.commit(async (tx) => {
    if (!(await liveTarget(tx, state, target))) return false;
    const tasks = await tx.doc(state.TasksDoc);
    tasks.proactive ||= {};
    if (action.kind === 'brief') {
      const own = Object.values(tasks.tasks).filter(
        (task) => (task.target_session_id || task.session_id) === target.sessionId,
      );
      const routine = routineBrief(own, now, target.settings.brief_at, timezone);
      if (routine.pending) return false;
      return sendBrief(tasks, { ...target, routineId: routine.id }, now);
    }
    return routeEntries(tasks, target, now, action.outcome);
  }, ctx());
  if (visible) notify(target.sessionId);
}

async function proactivePass(state, at, idle, signal, clock = () => at) {
  const { profiles } = await state.harness.snapshot(state.ProfilesDoc, ctx());
  if (!Object.values(profiles).some((profile) => profile.proactive && profile.proactive.level !== 'off')) return;
  const { sessions } = await state.harness.snapshot(state.SessionsDoc, ctx());
  const timezone = resolveTimezone();
  const now = localTime(at, timezone);
  const doc = (await state.harness.snapshot(state.TasksDoc, ctx())) ?? { tasks: {} };
  const targets = targetsFor(sessions, profiles, doc, now, timezone);
  await collectFailures(state, targets, now);
  const current = (await state.harness.snapshot(state.TasksDoc, ctx())) ?? doc;
  for (const target of targets) {
    target.summary = [...entriesFor(current.proactive?.deferred, target.sessionId), ...target.agenda];
    target.seen = current.proactive?.seen?.[target.sessionId];
  }
  const preferences = await state.harness.snapshot(state.SettingsDoc, ctx());
  const ledger = { ...current.proactive, limit: preferences?.proactive_daily_turns };
  while (!signal?.aborted) {
    const action = next(ledger, now, idle, targets);
    if (!action) return;
    if (action.kind === 'brief') return completePass(state, action, signal, now, timezone);
    let claimed = false;
    const outcome = await runCheckin(state, action.target, {
      now: at,
      signal,
      claimTurn: async () => {
        claimed = await reserveCheckin(state, action.target, localTime(clock(), timezone));
        return claimed;
      },
      remember: (print) => rememberSignals(state, action.target, print),
    });
    if (outcome && outcome.kind !== 'nothing') {
      return completePass(state, { ...action, outcome }, signal, localTime(clock(), timezone), timezone);
    }
    if (claimed) return;
    action.target.checkin = false;
  }
}

function proactiveTick(state) {
  const at = Date.now();
  if (running || at < nextPoll) return;
  nextPoll = at + POLL_MS;
  const idle = require('electron').powerMonitor?.getSystemIdleTime();
  if (idle === undefined) return;
  controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]);
  running = proactivePass(state, at, idle, signal, Date.now)
    .catch(() => {
      if (!controller.signal.aborted) console.warn('[agent] Falló el ciclo proactivo');
    })
    .finally(() => {
      running = undefined;
    });
}

async function stopProactive() {
  controller?.abort();
  await running;
  nextPoll = 0;
}

async function resolveIdea(id, accept) {
  const { harness, TasksDoc, SessionsDoc } = shared.state;
  const result = await harness.commit(async (tx) => {
    const task = (await tx.doc(TasksDoc)).tasks[id];
    if (!task?.proactive_idea) throw validation('La idea ya no está disponible');
    const session = (await tx.doc(SessionsDoc)).sessions[task.session_id];
    if (!session || session.deleted || session.incognito) throw validation('La conversación ya no está disponible');
    const disposition = accept ? 'accepted' : 'dismissed';
    if (task.proactive_idea === 'pending' && task.status === 'needs_input') {
      task.proactive_idea = disposition;
      transition(task, accept ? 'pending' : 'cancelled', accept ? 'Idea aceptada' : 'Idea descartada');
      if (accept) task.due_at = Date.now();
    } else if (task.proactive_idea !== disposition) {
      throw validation('La idea ya se resolvió');
    }
    return { sessionId: session.id, response: accept ? scheduledResult(task) : { cancelled: true, id } };
  }, ctx());
  notify(result.sessionId, false);
  return result.response;
}

module.exports = { proactivePass, proactiveTick, resolveIdea, runCheckin, stopProactive };
