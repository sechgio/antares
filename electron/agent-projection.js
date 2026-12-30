'use strict';

const { shared, bridge, ctx, commitSessions, conversation, providerCallId, observeStoredCommits } = require('./agent-shared');
const { pendingUserApprovals } = require('./agent-tool-approval');

const timing = require('./agent-reasoning-timing');

const NOTICE_KIND = shared.NOTICE_KIND;
const INTERRUPTED_RESULT = shared.INTERRUPTED_RESULT;

const COMPACTION_REASONS = {
  threshold: 'al alcanzar el umbral del contexto',
  overflow: 'el proveedor rechazó el contexto por tamaño',
  manual: 'manual',
};

const NOTIFY_MS = 90;
const notifyTimers = new Map();
const notifiedText = new WeakSet();

function emitChanged(payload) {
  if (shared.notify) {
    shared.notify('agent.changed', payload);
    return;
  }
  try {
    const win = require('./window-manager').getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('ipc-notify', 'agent.changed', payload);
  } catch { console.warn('No se pudo notificar el cambio de la conversación.'); }
}

function firstTextReady(convId) {
  const generation = shared.live.get(convId)?.generation;
  if (!generation || notifiedText.has(generation) || !partialText(convId).trim()) return false;
  notifiedText.add(generation);
  return true;
}

function notifyChanged(convId, partialOnly) {
  const pending = notifyTimers.get(convId);
  const firstText = firstTextReady(convId);
  if (!pending) return scheduleChange(convId, { partialOnly: Boolean(partialOnly) }, firstText);
  pending.partialOnly &&= Boolean(partialOnly);
  if (!firstText) return;
  clearTimeout(pending.timer);
  scheduleChange(convId, pending, true);
}

function scheduleChange(convId, batch, firstText) {
  notifyTimers.set(convId, batch);
  batch.timer = setTimeout(() => {
    notifyTimers.delete(convId);
    const sessionId = shared.convToSession.get(convId);
    if (!sessionId) return;
    const live = liveFor(convId);
    const revision = (live.transcriptRevision ?? 0) + 1;
    live.transcriptRevision = revision;
    shared.live.set(convId, live);
    const partial = batch.partialOnly ? projectPartial(convId) : null;
    emitChanged({ session_id: sessionId, revision, ...(partial ? { partial } : {}) });
  }, firstText ? 0 : NOTIFY_MS);
}

// @external(pi-durable) watchEvents mantiene en memoria el historial activo mientras haya observadores.
function observeIdleWrites(harness) {
  return observeStoredCommits(harness, ({ changes }) => {
    for (const change of changes) {
      if (change.type !== 'entry') continue;
      require('./agent-pending-inbox').invalidateResult(shared.state, change.value.conversationId);
      require('./agent-chat-learning').observe(change.value);
      require('./agent-skill-usage').observe(change.value);
      const id = change.value.conversationId;
      if (shared.live.has(id) && !shared.watchers.has(id)) notifyChanged(id);
    }
  });
}

async function observeTranscript(session) {
  const id = session.conversationId;
  const watcher = shared.watchers.get(id);
  if (watcher) return watcher.ready;
  if (shared.live.has(id)) return;
  shared.live.set(id, liveFor(id));
  await require('./agent-runtime').regenerateMemorySnapshot(session.id);
}

async function ensureWatcher(session, context) {
  return acquireWatcher(session, context).ready;
}

function acquireWatcher(session, context) {
  const convId = session.conversationId;
  const current = shared.watchers.get(convId);
  if (current) return current;
  const { pi, current: useCurrent } = shared.deps;
  const scope = context || ctx();
  const opening = useCurrent
    ? shared.state.harness.conversation(convId, scope).then((conv) => conv.watch(scope))
    : pi.watchEvents(shared.state.harness, convId, scope);
  const watcher = { holds: 0, stop: async () => (await opening).stop() };
  shared.watchers.set(convId, watcher);
  watcher.ready = opening.then((stream) => {
    if (shared.watchers.get(convId) !== watcher) return;
    watcher.stop = () => stream.stop();
    return useCurrent ? startViewWatcher(session, stream, watcher) : startWatcher(session, stream, watcher);
  }).catch((error) => {
    if (shared.watchers.get(convId) === watcher) {
      shared.watchers.delete(convId);
      watcher.stop().catch(() => console.warn('No se pudo detener la observación de la conversación.'));
    }
    throw error;
  });
  return watcher;
}

// @external(pi-durable) watchEvents entrega los eventos en microtareas, antes de que setImmediate cierre la suscripción.
function releaseWhenIdle(id, watcher) {
  setImmediate(() => {
    if (shared.watchers.get(id) !== watcher || watcher.holds) return;
    if (isRunning(id) || liveFor(id).compactions?.length) return;
    shared.watchers.delete(id);
    watcher.stop().catch(() => console.warn('No se pudo detener la observación de la conversación.'));
  });
}

async function withWatcher(id, operation) {
  const sessionId = shared.convToSession.get(id);
  if (!sessionId) return operation();
  const watcher = acquireWatcher({ id: sessionId, conversationId: id });
  watcher.holds++;
  try {
    await watcher.ready;
    if (shared.watchers.get(id) !== watcher) throw new Error('La conversación se cerró antes de iniciar el turno');
    return await operation();
  } finally {
    watcher.holds--;
    releaseWhenIdle(id, watcher);
  }
}

async function startWatcher(session, stream, watcher) {
  const convId = session.conversationId;
  applySnapshot(convId, stream.snapshot);
  stream.start(async (events) => {
    for (const event of events) applyEvent(convId, event);
    if (events.length) notifyChanged(convId, events.every((event) => event.type === 'message_update'));
    if (events.some((event) => event.type === 'message_end' && event.entry?.kind === 'pi.compaction')) {
      watcher.holds++;
      try {
        await require('./agent-runtime').regenerateMemorySnapshot(session.id);
      } finally {
        watcher.holds--;
      }
    }
    if (!isRunning(convId)) releaseWhenIdle(convId, watcher);
  });
  await require('./agent-runtime').regenerateMemorySnapshot(session.id);
  releaseWhenIdle(convId, watcher);
}

function applyConversationView(id, value) {
  const live = liveFor(id);
  const state = value.docs['pi.live'] || {};
  const inbox = value.docs['pi.inbox']?.items || [];
  const tools = (state.tools || []).map((slot) => {
    if (slot.status !== 'running') return slot;
    const previous = live.tools?.find(({ callId, taskId }) => callId === slot.callId && taskId === slot.taskId);
    return { ...slot, startedAt: previous?.startedAt ?? slot.startedAt ?? Date.now() };
  });
  applySnapshot(id, { ...state, tools, inbox });
}

async function startViewWatcher(session, stream, watcher) {
  const id = session.conversationId;
  let previous = stream.value;
  applyConversationView(id, previous);
  stream.start(async (change) => {
    if (change.kind !== 'value' || shared.watchers.get(id) !== watcher) return;
    const value = change.value;
    const before = previous.docs['pi.live'] || {};
    const after = value.docs['pi.live'] || {};
    const seen = new Set(previous.entries.map((entry) => entry.id));
    const entries = value.entries === previous.entries ? [] : value.entries.filter((entry) => !seen.has(entry.id));
    const inboxChanged = previous.docs['pi.inbox'] !== value.docs['pi.inbox'];
    previous = value;
    const replacedRun = before.run?.inputs[0] && after.run?.inputs[0] && before.run.inputs[0] !== after.run.inputs[0];
    for (const entry of entries) {
      if (entry.kind === 'pi.assistant') applyEvent(id, { type: 'message_end', entry });
    }
    if (before.run && (!after.run || replacedRun)) applyEvent(id, { type: 'run_end', inputs: before.run.inputs });
    if (after.run && (!before.run || replacedRun)) applyEvent(id, { type: 'run_start', inputs: after.run.inputs });
    if (after.compactionFailure && after.compactionFailure.taskId !== before.compactionFailure?.taskId) {
      const { taskId, error: message } = after.compactionFailure;
      applyEvent(id, { type: 'task_failed', taskId, kind: 'pi.compaction', message });
    }
    const failure = after.runFailure;
    if (failure && failure.taskId !== before.runFailure?.taskId && ['faulted', 'orphaned', 'restart_limit'].includes(failure.reason)) {
      applyEvent(id, { type: 'task_failed', message: failure.detail || failure.reason });
    }
    applyConversationView(id, value);
    if (after.generation?.message) timing.trackThinking(id, after.generation.message);
    const onlyPartial = !entries.length && !inboxChanged && before.run === after.run &&
      before.tools === after.tools && before.compactions === after.compactions && after.generation?.message;
    notifyChanged(id, onlyPartial);
    if (entries.some(({ kind }) => kind === 'pi.compaction')) {
      watcher.holds++;
      try {
        await require('./agent-runtime').regenerateMemorySnapshot(session.id);
      } finally {
        watcher.holds--;
      }
    }
    if (!isRunning(id)) releaseWhenIdle(id, watcher);
  });
  await require('./agent-runtime').regenerateMemorySnapshot(session.id);
  releaseWhenIdle(id, watcher);
}

function stableEntries(entries, keyOf = entry => entry.id) {
  const latest = new Map();
  for (const entry of entries) {
    const key = keyOf(entry) ?? Symbol('entry without id');
    const previous = latest.get(key);
    if (!previous || (entry.seq ?? -1) >= (previous.seq ?? -1)) latest.set(key, entry);
  }
  return [...latest.values()];
}

function snapshotTools(convId, tools) {
  if (!tools) return [];
  const previous = liveFor(convId).tools || [];
  const active = new Map(tools.map(slot => [slot.callId, slot]));
  const retained = previous.filter(slot => active.has(slot.callId) && slot.taskId === active.get(slot.callId).taskId);
  const ordered = stableEntries([...retained, ...tools], slot => slot.callId);
  const start = new Map(retained.map(slot => [slot.callId, slot.startedAt]));
  return ordered.map(slot => start.has(slot.callId) && start.get(slot.callId) !== undefined
    ? { ...slot, startedAt: start.get(slot.callId) } : slot);
}

function snapshotGeneration(convId, generation) {
  const previous = liveFor(convId).generation;
  if (!generation || !previous || generation.taskId !== previous.taskId) return generation;
  if (generation.message?.timestamp !== previous.message?.timestamp) return generation;
  return previous.seq > generation.seq ? previous : generation;
}

function applySnapshot(convId, { run, generation, tools, compactions, inbox }) {
  tools = snapshotTools(convId, tools);
  generation = snapshotGeneration(convId, generation);
  shared.live.set(convId, { run, generation, tools, compactions, inbox, transcriptRevision: liveFor(convId).transcriptRevision ?? 0 });
}

function releaseTurnResources(convId, inputs) {
  require('./agent-tool-gating').requireSkill(convId, null);
  try {
    const sessionId = shared.convToSession.get(convId);
    if (sessionId) require('./agent-browser').release(sessionId);
  } catch { console.warn('No se pudo liberar el navegador al terminar el turno.'); }
  require('./agent-http').revokeRuns(shared.convToSession.get(convId), inputs)
    .then((changed) => { if (changed) notifyChanged(convId); })
    .catch(() => console.warn('No se pudo actualizar el estado del turno.'));
}

function repeatedGenerationEvent(live, event) {
  if (!['message_start', 'message_update'].includes(event.type) || !Number.isFinite(event.seq)) return false;
  const generation = live.generation;
  if (event.type === 'message_start' && event.message?.timestamp !== generation?.message?.timestamp) return false;
  return generation?.seq >= event.seq;
}

function applyEvent(convId, event) {
  const live = liveFor(convId);
  if (repeatedGenerationEvent(live, event)) return;
  switch (event.type) {
    case 'snapshot':
      applySnapshot(convId, event);
      return;
    case 'run_start':
      shared.rounds.delete(convId);
      shared.turns.delete(convId);
      live.run = { inputs: event.inputs };
      break;
    case 'run_end':
      timing.clearThinkingSpans(convId);
      releaseTurnResources(convId, event.inputs);
      require('./agent-checkpoint').endTurn(convId, event.inputs);
      require('./agent-skill-usage').finish(shared.turns.get(convId));
      require('./agent-auto-continue').reportTurn(shared.turns.get(convId));
      delete live.run;
      delete live.generation;
      live.tools = [];
      for (const id of event.inputs || []) shared.unattendedApps.delete(id);
      break;
    case 'message_start':
      if (event.message && event.message.role === 'assistant') {
        timing.clearThinkingSpans(convId);
        live.generation = { ...live.generation, message: event.message, seq: event.seq };
        timing.trackThinking(convId, event.message);
      }
      break;
    case 'message_end':
      if (event.entry && event.entry.kind === 'pi.assistant') {
        timing.closeThinkingSpan(convId, event.entry.model && event.entry.model[0]);
        timing.clearThinkingSpans(convId);
        delete live.generation;
      }
      break;
    case 'message_update': {
      const message = live.generation && live.generation.message;
      if (!message) break;
      let next = { ...message, content: [...(message.content || [])] };
      for (const change of event.changes || []) {
        if (change.type === 'message') {
          next = { ...change.message, content: [...(change.message.content || [])] };
          continue;
        }
        if (
          change.type === 'text_start' ||
          change.type === 'thinking_start' ||
          change.type === 'toolcall_start' ||
          change.type === 'block'
        ) {
          next.content[change.contentIndex] = change.block;
        } else if (change.type === 'text_delta' || change.type === 'thinking_delta') {
          const block = next.content[change.contentIndex];
          if (block)
            next.content[change.contentIndex] = { ...block, text: (block.text || block.thinking || '') + change.delta };
        }
      }
      live.generation.message = next;
      live.generation.seq = event.seq;
      timing.trackThinking(convId, next);
      break;
    }
    case 'tool_execution_start':
      live.tools = upsertSlot(live.tools, event, { status: 'running', startedAt: Date.now() });
      break;
    case 'tool_execution_update':
      if (event.output) {
        const slot = (live.tools || []).find((s) => s.callId === event.toolCallId) || {};
        const output =
          'set' in event.output
            ? event.output.set
            : String(slot.output || '').slice(event.output.trimStart || 0) + (event.output.append || '');
        live.tools = upsertSlot(live.tools, event, { status: 'running', output });
      }
      break;
    case 'tool_execution_end':
      live.tools = upsertSlot(live.tools, event, { status: 'done', entry: event.entry });
      break;
    case 'inbox_update':
      live.inbox = event.items;
      break;
    case 'compaction_start':
      live.compactions = [...(live.compactions || []), { taskId: event.taskId, reason: event.reason }];
      break;
    case 'compaction_end':
      live.compactions = (live.compactions || []).filter((c) => c.taskId !== event.taskId);
      break;
    case 'task_failed': {
      const sessionId = shared.convToSession.get(convId);
      if (sessionId) {
        commitSessions((sessions) => {
          const session = sessions[sessionId];
          if (session)
            session.last_error =
              require('./agent-provider-registry').sanitizeProviderError(event.message).slice(0, 300) || session.last_error;
        }).catch(() => console.warn('No se pudo registrar el error de la sesión.'));
        if (event.kind === 'pi.compaction') {
          conversation(sessionId)
            .then((conv) =>
              conv.submit(
                {
                  type: 'write',
                  requestId: `compaction-failed:${event.taskId}`,
                  entry: {
                    kind: NOTICE_KIND,
                    data: {
                      text:
                        `⚠ La compactación del contexto falló: ${event.message}. ` +
                        'El turno se detuvo para no continuar con un contexto incompleto; al reanudar se volverá a intentar.',
                    },
                  },
                },
                ctx(),
              ),
            )
            .catch(() => console.warn('No se pudo guardar el aviso del turno fallido.'));
        }
      }
      break;
    }
    default:
      break;
  }
  shared.live.set(convId, live);
}

function staleSlot(slots, event, change) {
  const previous = slots.find(slot => slot.callId === event.toolCallId);
  if (previous && (previous.status === 'done' || (event.seq !== undefined && previous.seq >= event.seq))) return true;
  if (previous?.startedAt) change.startedAt = previous.startedAt;
  if (event.seq !== undefined) change.seq = event.seq;
  return false;
}

function upsertSlot(tools, event, change) {
  const slots = tools || [];
  if (staleSlot(slots, event, change)) return slots;
  return replaceSlot(slots, event, change);
}

function replaceSlot(slots, event, change) {
  const index = slots.findIndex(slot => slot.callId === event.toolCallId);
  if (index < 0) {
    return [...slots, { callId: event.toolCallId, name: event.toolName, ...change }];
  }
  const updated = slots.slice();
  updated[index] = { ...slots[index], ...change };
  return updated;
}

function liveFor(convId) {
  return shared.live.get(convId) || { tools: [], inbox: [] };
}

function isRunning(convId) {
  const live = liveFor(convId);
  return !!(live.run || (live.inbox && live.inbox.length > 0));
}

function partialText(convId) {
  const live = liveFor(convId);
  const message = live.generation && live.generation.message;
  if (!message || !Array.isArray(message.content)) return '';
  const text = message.content
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('');
  return require('./agent-response').cleanNotice(text, shared.turns.get(convId)?.literal);
}

function partialReasoning(convId) {
  const live = liveFor(convId);
  return timing.reasoningOf(live.generation && live.generation.message);
}

function projectPartial(convId) {
  const content = partialText(convId);
  const reasoning = partialReasoning(convId);
  if (!content && !reasoning) return null;
  const reasoningMs = timing.partialReasoningMs(convId, reasoning);
  return {
    role: 'assistant', content, partial: true,
    ts: liveFor(convId).generation?.message?.timestamp ?? Date.now(),
    ...(reasoning ? { reasoning } : {}),
    ...(reasoningMs === undefined ? {} : { reasoning_ms: reasoningMs }),
  };
}

function textOf(message) {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content;
  return (message.content || [])
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('');
}

function projectsAssistant(entry, message) {
  return entry.kind === 'pi.assistant' && message &&
    (message.content?.length || message.errorMessage || Array.isArray(entry.data?.tool_calls));
}

function toolResultText(name, message) {
  const card = { profile_propose: '{"profile_proposal":', connection_request: '{"connection_request":' }[name];
  if (card && !message.isError && Array.isArray(message.content)) {
    const proposal = message.content.find((block) => block?.type === 'text' && block.text?.startsWith(card));
    if (proposal) return proposal.text;
  }
  return textOf(message);
}

function userTextOf(message) {
  if (!message || typeof message.content === 'string') return textOf(message);
  return (message.content || [])
    .filter((block) => block && block.type === 'text' && !String(block.text || '').startsWith(shared.CONTEXT_MARKER))
    .map((block) => block.text || '')
    .join('');
}

function userAttachmentsOf(message) {
  if (!message || !Array.isArray(message.content)) return [];
  const context = message.content.findLast(
    (block) => block && block.type === 'text' && String(block.text || '').startsWith(shared.CONTEXT_MARKER),
  );
  return attachmentsOfContext(context);
}

function attachmentReadPaths(files) {
  const paths = new Map();
  for (const file of files) {
    if (file.folder || !require('path').isAbsolute(file.path)) return null;
    const ref = 'adj:' + require('crypto').createHash('sha256').update(file.path).digest('base64url').slice(0, 8);
    if (paths.has(ref)) return null;
    paths.set(ref, file.path);
  }
  return paths;
}

function attachmentsOfContext(context) {
  if (context?.type !== 'text' || !context.text?.startsWith(shared.CONTEXT_MARKER)) return [];
  const marker = `\n${shared.ATTACHMENTS_MARKER}\n`;
  const start = context.text.lastIndexOf(marker);
  if (start < 0) return [];
  try {
    const items = JSON.parse(context.text.slice(start + marker.length));
    return Array.isArray(items)
      ? items
          .filter((item) => item && typeof item.path === 'string' && typeof item.folder === 'boolean')
          .map((item) => ({ path: item.path, folder: item.folder }))
      : [];
  } catch {
    console.warn('No se pudieron recuperar los adjuntos del mensaje.');
    return [];
  }
}

async function projectQueuedSteers(convId, ts) {
  if (!liveFor(convId).inbox?.some((item) => item.mode === 'steer')) return [];
  const inbox = await shared.state.harness.snapshot(shared.deps.pi.InboxDoc, convId, ctx());
  return (inbox?.items || []).flatMap((item) => {
    if (
      item.mode !== 'steer' ||
      !Array.isArray(item.content) ||
      !item.content.some((block) => block?.type === 'text' && block.text.startsWith(shared.CONTEXT_MARKER))
    ) return [];
    const content = userTextOf(item);
    const attachments = userAttachmentsOf(item);
    return content || attachments.length
      ? [{ role: 'user', content, ...(attachments.length ? { attachments } : {}), received: true, submission_id: item.id, ts }]
      : [];
  });
}

function entryTs(entry, message) {
  if (message && typeof message.timestamp === 'number') return message.timestamp;
  if (entry.data && typeof entry.data.ts === 'number') return entry.data.ts;
  return 0;
}

function publicReply(text, at, privatePeriods) {
  if (privatePeriods?.some(([start, end]) => at >= start && at <= (end ?? Infinity))) return null;
  return { text, at };
}

function latestReply(items) {
  for (const entry of items) {
    if (entry.kind !== 'pi.assistant') continue;
    const message = entry.model?.[0];
    const text = textOf(message).trim();
    const at = entryTs(entry, message);
    if (text && at) return { text, at };
  }
  return null;
}

async function profileReply(conv, privatePeriods) {
  let remaining = 48;
  let cursor;
  do {
    const page = await conv.entries({}, cursor ? Math.min(8, remaining) : 1, cursor, ctx());
    const reply = latestReply(page.items);
    if (reply) return publicReply(reply.text, reply.at, privatePeriods);
    remaining -= page.items.length;
    cursor = page.next;
  } while (cursor && remaining > 0);
  return null;
}

async function allEntries(conv) {
  const entries = [];
  let cursor;
  do {
    const page = await conv.entries({}, 500, cursor, ctx());
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return entries.reverse();
}

const TRANSCRIPT_PAGE_SIZE = 100;

function visibleUser(entry) {
  return entry.kind === 'pi.user' && !textOf(entry.model?.[0]).startsWith(shared.CHECK_MARKER);
}

async function transcriptEntries(conv, before) {
  const query = before === undefined ? {} : { maxEntryId: before - 1 };
  const entries = [];
  let cursor;
  do {
    const page = await conv.entries(query, TRANSCRIPT_PAGE_SIZE, cursor, ctx());
    entries.push(...page.items);
    cursor = page.next;
    const boundary = entries.findLastIndex(visibleUser);
    if (boundary >= 0 && (cursor || boundary < entries.length - 1)) {
      return { entries: entries.slice(0, boundary + 1).reverse(), before: entries[boundary].id };
    }
  } while (cursor);
  return { entries: entries.reverse(), before: null };
}

async function transcriptAround(conv, id) {
  const newest = (await conv.entries({}, 1, undefined, ctx())).items[0]?.id ?? id;
  let minEntryId = id + 1;
  for (let width = 200; minEntryId <= newest; width *= 2) {
    const maxEntryId = Math.min(minEntryId + width - 1, newest);
    let cursor;
    let nextTurn;
    do {
      const page = await conv.entries({ minEntryId, maxEntryId }, TRANSCRIPT_PAGE_SIZE, cursor, ctx());
      const user = page.items.findLast(visibleUser);
      if (user) nextTurn = user.id;
      cursor = page.next;
    } while (cursor);
    if (nextTurn !== undefined) return transcriptEntries(conv, nextTurn);
    minEntryId = maxEntryId + 1;
  }
  return transcriptEntries(conv);
}

async function searchTranscript(conv, query) {
  const words = query.toLocaleLowerCase('es').split(/\s+/);
  const matches = [];
  let cursor;
  for (let index = 0; index < 20; index += 1) {
    const page = await conv.entries({}, 200, cursor, ctx());
    for (const entry of page.items) {
      const message = entry.model?.[0];
      const content = visibleUser(entry) ? userTextOf(message) : entry.kind === 'pi.assistant' ? textOf(message) : '';
      const normalized = content.toLocaleLowerCase('es');
      if (!content || !words.every((word) => normalized.includes(word))) continue;
      const start = Math.max(0, normalized.indexOf(words[0]) - 45);
      matches.push({ id: entry.id, text: content.slice(start, start + 220), ts: entryTs(entry, message) });
      if (matches.length === 30) return { matches, truncated: true };
    }
    cursor = page.next;
    if (!cursor) break;
  }
  return { matches, truncated: !!cursor };
}

async function transcriptOrigin(conv, kind, ref) {
  let cursor;
  let callId = { decision: ref }[kind];
  do {
    const page = await conv.entries({}, 500, cursor, ctx());
    for (const entry of page.items) {
      if (kind === 'task') {
        if (entry.kind === NOTICE_KIND && entry.data?.handoff?.task_id === ref) return entry.id;
        continue;
      }
      const message = entry.model?.[0];
      if (entry.kind === 'pi.assistant' && callId &&
          message?.content?.some?.((block) => block.type === 'toolCall' && block.id === callId)) return entry.id;
      if (entry.kind !== 'pi.tool-result' || callId || !message?.toolCallId) continue;
      const content = textOf(message);
      if (!content.includes(ref)) continue;
      try {
        if (JSON.parse(content)?.artifact?.id === ref) callId = message.toolCallId;
      } catch {
      }
    }
    cursor = page.next;
  } while (cursor);
  return null;
}

function contextTokens(usage) {
  return ['input', 'output', 'cacheRead', 'cacheWrite'].reduce((sum, key) => sum + (Number(usage[key]) || 0), 0);
}

async function conversationSpend(convId) {
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const doc = await shared.state.harness.snapshot(shared.deps.pi.UsageDoc, convId, ctx());
  for (const usage of Object.values((doc && doc.models) || {})) {
    totals.input += Number(usage.input) || 0;
    totals.output += Number(usage.output) || 0;
    totals.cacheRead += Number(usage.cacheRead) || 0;
    totals.cacheWrite += Number(usage.cacheWrite) || 0;
    totals.cost += Number(usage.cost && usage.cost.total) || 0;
  }
  return totals;
}

function markReadRetries(byCall, effects) {
  for (const retry of effects) {
    const id = providerCallId(retry.call_id);
    if (!id.endsWith('#read-retry') || retry.status !== 'succeeded') continue;
    const key = id.slice(0, -'#read-retry'.length);
    const prior = byCall.get(key);
    if (prior?.status !== 'failed' || prior.method !== retry.method) continue;
    if (retry.call_id !== prior.call_id.replace(key, id)) continue;
    byCall.set(key, { ...retry, retried: true });
  }
}

async function effectsForResults(sessionId, results) {
  const byCall = new Map();
  if (!results.size) return byCall;
  const ids = new Set();
  for (const { msg } of results.values()) ids.add(msg.toolCallId);
  const { dispatches: effects } = await bridge('agent_internal_effects', { session_id: sessionId });
  if (!Array.isArray(effects)) throw new Error('No se pudieron verificar los efectos de las acciones del agente.');
  for (const effect of effects) {
    if (!effect?.call_id) continue;
    const id = providerCallId(effect.call_id);
    if (ids.has(id)) byCall.set(id, byCall.has(id) ? null : effect);
  }
  markReadRetries(byCall, effects);
  return byCall;
}

async function readResults(conv, sessionId, entriesOverride) {
  const entries = stableEntries(entriesOverride ?? await allEntries(conv));
  const resultByCall = new Map();
  let assistantId = '';
  for (const entry of entries) {
    if (entry.kind === 'pi.assistant') assistantId = entry.id;
    if (entry.kind !== 'pi.tool-result') continue;
    const msg = entry.model?.[0];
    const key = msg && `${assistantId}:${msg.toolCallId}`;
    if (msg && (!resultByCall.has(key) || (entry.seq ?? -1) > (resultByCall.get(key).entry.seq ?? -1))) resultByCall.set(key, { entry, msg });
  }
  return { entries, resultByCall, effectByCall: await effectsForResults(sessionId, resultByCall) };
}

function closeSegments(messages) {
  let start;
  let last;
  let hasTools = false;
  for (const message of messages) {
    if (message.role === 'user') {
      if (last && hasTools && !last.outcome && last.tool_calls?.length && !last.tool_calls.some(c => c.name === 'ask_user')) {
        last.duration_ms = Math.max(0, message.ts - start);
      }
      start = message.ts;
      last = undefined;
      hasTools = false;
    } else if (message.role === 'assistant' && !message.notice && start !== undefined) {
      last = message;
      hasTools ||= !!message.tool_calls?.length;
      if (hasTools && (!message.tool_calls?.length || message.outcome)) {
        last.duration_ms = Math.max(0, message.ts - start);
      }
    }
  }
}

async function projectMessages(conv, session, entriesOverride, historical = false) {
  const convId = session.conversationId;
  const live = historical ? {} : liveFor(convId);
  const [approvals, { entries, resultByCall, effectByCall }, spend] = await Promise.all([
    pendingUserApprovals(session.id),
    readResults(conv, session.id, entriesOverride),
    conversationSpend(convId),
  ]);
  const pending = approvals.map(
    (approval) => {
      const review = shared.approvalReviews.get(approval.id);
      return review ? { ...approval, security_review: { verdict: review.verdict, reason: review.reason } } : approval;
    },
  );
  const pendingByCall = new Map(pending.map((a) => [providerCallId(a.call_id), a]));
  const entryId = (entry) => entriesOverride ? { id: entry.id } : {};
  const handoffTasks = entries.some((entry) => entry.kind === NOTICE_KIND && entry.data?.handoff)
    ? (await shared.state.harness.snapshot(shared.state.TasksDoc, ctx()))?.tasks
    : undefined;

  const slotByCall = new Map((live.tools || []).map((slot) => [slot.callId, slot]));
  const lastAssistant = entries.findLast((entry) => entry.kind === 'pi.assistant');
  const liveRound = live.run && lastAssistant ? lastAssistant.id : null;

  const messages = [];
  const usage = {
    input: spend.input,
    output: spend.output,
    cached: spend.cacheRead,
    prompt: spend.input + spend.cacheRead + spend.cacheWrite,
    context: 0,
    cost: spend.cost,
    compactions: 0,
  };
  let lastUsageMessage;
  let attachments = [];
  for (const entry of entries) {
    const msg = entry.model && entry.model[0];
    if (entry.kind === 'pi.compaction') usage.compactions += 1;
    if (entry.kind === 'pi.assistant' && msg && msg.usage) {
      lastUsageMessage = msg;
      usage.context = contextTokens(msg.antaresContextUsage ?? msg.usage);
    }
    if (entry.kind === 'pi.user') {
      if (textOf(msg).startsWith(shared.CHECK_MARKER)) continue;
      const content = userTextOf(msg);
      attachments = userAttachmentsOf(msg);
      if (content || attachments.length)
        messages.push({
          role: 'user',
          ...entryId(entry),
          content,
          ...(attachments.length ? { attachments } : {}),
          ts: entryTs(entry, msg),
        });
      continue;
    }
    if (entry.kind === NOTICE_KIND) {
      const handoff = entry.data?.handoff;
      const task = handoff && handoffTasks?.[handoff.task_id];
      messages.push({
        role: 'assistant',
        ...entryId(entry),
        content: String((entry.data && entry.data.text) || ''),
        ...(entry.data?.outcome ? { outcome: entry.data.outcome, summary: entry.data.summary } : {}),
        notice: true,
        ...(entry.data?.sheet_connection_error ? { tool_calls: [{
          id: `sheet:${entry.id}`, name: 'gsheets_read', params: {}, gated: false,
          channel: 'cloud', status: 'failed', result: entry.data.sheet_connection_error,
        }] } : {}),
        ...(handoff ? { handoff: { ...handoff, ...(task ? { status: task.status } : {}) } } : {}),
        ts: entryTs(entry, msg),
      });
      continue;
    }
    if (entry.kind === 'pi.compaction') {
      const { unwrapCompactionSummary, isEmergencySummary } = require('./agent-compaction');
      const raw = textOf(msg);
      const metrics = session.compaction_metrics?.[entry.id];
      if (metrics) {
        usage.context = metrics.tokens_after;
        messages.push({
          role: 'assistant', ...entryId(entry), notice: true, compaction: metrics, ts: entryTs(entry, msg),
          content: `Contexto compactado · ≈ ${metrics.tokens_before} → ${metrics.tokens_after} tokens`,
        });
      }
      if (isEmergencySummary(unwrapCompactionSummary(raw) || raw.trim())) {
        const reason = COMPACTION_REASONS[entry.data && entry.data.reason] || 'contexto comprimido';
        messages.push({
          role: 'assistant',
          ...entryId(entry),
          content:
            `⚠ Contexto compactado con un resumen de emergencia — ${reason}. ` +
            'El modelo no pudo resumir y se conservó un extracto mecánico; puede faltar detalle de lo anterior.',
          notice: true,
          ts: entryTs(entry, msg),
        });
      }
      continue;
    }
    if (entry.kind === 'pi.tool-result' && msg) {
      if (entriesOverride) continue;
      messages.push({
        role: 'tool_result',
        ...entryId(entry),
        tool_use_id: msg.toolCallId,
        name: msg.toolName,
        content: textOf(msg),
        ts: entryTs(entry, msg),
      });
      continue;
    }
    if (projectsAssistant(entry, msg)) {
      const content = textOf(msg);
      const unansweredError = msg.stopReason === 'error' && !content.trim();
      const calls = (msg.content || []).filter((block) => block && block.type === 'toolCall');
      const tool_calls = stableEntries(calls).map((call) => {
        const projected = projectCall(call, resultByCall, slotByCall, pendingByCall, effectByCall, entry, entry.id === liveRound);
        if (call.name === 'fs_read' && String(call.arguments?.path).startsWith('adj:')) {
          const path = attachmentReadPaths(attachments)?.get(call.arguments.path);
          if (path) projected.params = { ...projected.params, path };
        }
        return projected;
      });
      const legacy = Array.isArray(entry.data && entry.data.tool_calls) ? entry.data.tool_calls : null;
      const reasoning = timing.reasoningOf(msg);
      const reasoningMs = timing.partialReasoningMs(convId, reasoning);
      messages.push({
        role: 'assistant',
        ...entryId(entry),
        content: unansweredError ? providerFailureNotice(msg.errorMessage) : content,
        ...(msg.missing_file && { missing_file: true }),
        ...(msg.response_language ? { response_language: msg.response_language } : {}),
        ...(msg.outcome ? { outcome: msg.outcome, summary: msg.summary } : {}),
        ...(unansweredError ? { notice: true } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(reasoningMs !== undefined ? { reasoning_ms: reasoningMs } : {}),
        ...(tool_calls.length ? { tool_calls } : {}),
        ...(legacy ? { tool_calls: mergeLegacyCalls(legacy, tool_calls) } : {}),
        ts: entryTs(entry, msg),
      });
      continue;
    }
  }
  if (lastUsageMessage) {
    const turn = lastUsageMessage.usage;
    usage.turn = {
      input: Number(turn.input) || 0,
      output: Number(turn.output) || 0,
      cached: Number(turn.cacheRead) || 0,
      cost: Number(turn.cost && turn.cost.total) || 0,
    };
  }
  const ref = lastUsageMessage || session;
  const model = ref.provider && ref.model ? shared.state.models.getModel(ref.provider, ref.model) : null;
  if (model && Number(model.contextWindow) > 0) usage.window = Number(model.workingWindow || model.contextWindow);
  closeSegments(messages);
  return { messages, pending, usage: usage.input + usage.output > 0 ? usage : null };
}

function providerFailureNotice(error) {
  if (/JSON nesting too deep/i.test(error || '')) {
    return 'El proveedor rechazó la solicitud porque una herramienta supera su límite de anidamiento. Puedes volver a enviar el mensaje.';
  }
  return 'El proveedor de IA no pudo responder. Puedes volver a enviar el mensaje.';
}

function mergeLegacyCalls(legacy, projected) {
  const byId = new Map(projected.map((c) => [c.id, c]));
  return legacy.map((call) => ({ ...call, ...(byId.get(call.id) || {}) }));
}

function sanitizeUndo(undo) {
  if (!undo || typeof undo !== 'object') return null;
  return {
    available: undo.available === true,
    ...(undo.kind === 'delete' || undo.kind === 'restore' ? { kind: undo.kind } : {}),
    ...(typeof undo.reason === 'string' && undo.reason ? { reason: undo.reason } : {}),
    ...(typeof undo.undone_at === 'number' ? { undone_at: undo.undone_at } : {}),
  };
}

function projectCall(call, resultByCall, slotByCall, pendingByCall, effectByCall, assistantEntry, inLiveRound = false) {
  const spec = shared.toolSpecs.get(call.name);
  const pending = pendingByCall.get(call.id);
  const result = resultByCall.get(`${assistantEntry.id}:${call.id}`);
  const candidate = effectByCall.get(call.id);
  const recovered = !!(
    candidate &&
    candidate.recovered === true &&
    candidate.status === 'succeeded' &&
    /interrump|inciert/i.test(result ? textOf(result.msg) : '')
  );
  const effect =
    result &&
    candidate &&
    candidate.method === call.name &&
    (recovered
      ? true
      : result.msg.isError
        ? candidate.status === 'failed' || candidate.status === 'uncertain'
        : candidate.status === 'succeeded' || candidate.status === 'submitted')
      ? candidate
      : null;
  const undo = sanitizeUndo(effect && effect.undo);
  const base = {
    id: call.id,
    name: call.name,
    params: call.arguments || {},
    gated: !!(spec && spec.gated),
    dispatch_id: (effect && effect.call_id) || null,
    channel: (pending && pending.channel) || (effect && effect.channel) || (spec && spec.channel) || null,
    approval_source:
      effect && effect.approval_source && effect.approval_source !== 'none' ? effect.approval_source : null,
    ...recoveryBadge(effect),
    ...(undo ? { undo } : {}),
    result: null,
    status: 'queued',
  };
  const legacy = Array.isArray(assistantEntry.data && assistantEntry.data.tool_calls)
    ? assistantEntry.data.tool_calls.find((c) => c && c.id === call.id)
    : null;
  if (legacy && legacy.gated !== undefined) base.gated = !!legacy.gated;

  if (result) {
    if (effect && effect.recovered) {
      base.result = JSON.stringify({ recovered: true, detail: 'La escritura terminó antes de cerrar la aplicación' });
      base.status = 'done';
      return base;
    }
    base.result = toolResultText(call.name, result.msg);
    const diagnostics = (result.entry.data && result.entry.data.diagnostics) || [];
    const blocked =
      result.msg.isError && diagnostics.some((d) => d && (d.code === 'blocked' || d.code === 'tool_unavailable'));
    if (blocked && spec?.kind === 'native' && spec.module === 'connections') {
      const prefix = 'Tool call blocked: ';
      const diagnostic = diagnostics.find((d) =>
        d?.code === 'blocked' && typeof d.message === 'string' && d.message.startsWith(`${prefix}{"error":`));
      if (diagnostic) base.result = diagnostic.message.slice(prefix.length);
    }
    const aborted = result.msg.isError && diagnostics.some((d) => d && d.code === 'aborted');
    if (aborted) base.result = base.result.replace(/\n?<harness>\n[\s\S]*?\n<\/harness>\s*$/, '') || INTERRUPTED_RESULT;
    base.status = !result.msg.isError ? 'done' : blocked ? 'denied' : aborted ? 'interrupted' : 'failed';
    try {
      const receipt = JSON.parse(base.result);
      if (receipt.queued === true || receipt.submitted === true) base.status = 'submitted';
      else if (receipt.uncertain === true || receipt.interrupted === true) base.status = 'interrupted';
    } catch {}
    return base;
  }
  if (pending) {
    base.status = 'pending';
    return base;
  }
  const slot = slotByCall.get(call.id);
  if ((slot && slot.status !== 'done') || (!slot && inLiveRound)) {
    base.status = slot && slot.status === 'running' ? 'running' : 'queued';
    if (slot && slot.output) base.output = slot.output;
    if (slot && slot.status === 'running' && slot.startedAt) base.started_at = slot.startedAt;
    return base;
  }
  base.status = 'interrupted';
  base.result = INTERRUPTED_RESULT;
  return base;
}

function recoveryBadge(effect) {
  return effect?.recovered || effect?.retried ? { recovered: true } : {};
}

module.exports = {
  applyEvent,
  stableEntries,
  userTextOf,
  emitChanged,
  observeIdleWrites,
  observeTranscript,
  withWatcher,
  ensureWatcher,
  notifyChanged,
  liveFor,
  isRunning,
  partialText,
  partialReasoning,
  partialReasoningMs: timing.partialReasoningMs,
  projectPartial,
  profileReply,
  transcriptEntries,
  transcriptAround,
  searchTranscript,
  transcriptOrigin,
  allEntries,
  projectMessages,
  attachmentsOfContext,
  attachmentReadPaths,
  projectQueuedSteers,
};
