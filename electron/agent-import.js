'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TERMINAL_CALL_STATUSES = new Set(['done', 'denied', 'failed', 'interrupted']);

function readLegacyRecords(file, initial, valid) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return initial;
    throw new Error('No se pudo importar el historial anterior. Comprueba los archivos de conversaciones y aprobaciones.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) !== Array.isArray(initial) ||
      !Object.values(data).every(valid)) {
    throw new Error('No se pudo importar el historial anterior. Formato desconocido.');
  }
  return data;
}

const API_BY_STYLE = { anthropic_messages: 'anthropic-messages', openai_responses: 'openai-responses' };

function _apiFor(style) {
  return API_BY_STYLE[style] || 'openai-completions';
}

function _resolveStyle(provider) {
  const catalog = require('../shared/ai-providers-catalog.json');
  return catalog.providers[provider]?.chat?.style || 'openai_chat';
}

function _assistantMessage(msg, session, ts) {
  const content = [];
  if (msg.content) content.push({ type: 'text', text: String(msg.content) });
  for (const call of msg.tool_calls || []) {
    content.push({
      type: 'toolCall',
      id: String(call.id),
      name: String(call.name),
      arguments: call.params && typeof call.params === 'object' ? call.params : {},
    });
  }
  return {
    role: 'assistant',
    content,
    api: _apiFor(session.style || _resolveStyle(session.provider)),
    provider: session.provider,
    model: session.model,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: {} },
    stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop',
    timestamp: ts,
  };
}

function _entryFor(msg, session, deniedCalls) {
  const ts = typeof msg.ts === 'number' ? msg.ts : 0;
  if (msg.role === 'user') {
    return {
      kind: 'pi.user',
      model: [{ role: 'user', content: String(msg.content || ''), timestamp: ts }],
      data: { ts },
    };
  }
  if (msg.role === 'tool_result') {
    const text = String(msg.content || '');
    let isError = false;
    try { isError = !!JSON.parse(text).error; } catch {}
    return {
      kind: 'pi.tool-result',
      model: [{
        role: 'toolResult',
        toolCallId: String(msg.tool_use_id || ''),
        toolName: String(msg.name || ''),
        content: [{ type: 'text', text }],
        isError,
        timestamp: ts,
      }],
      data: { ts },
    };
  }
  if (msg.role === 'assistant') {
    const tool_calls = (msg.tool_calls || []).map((call) => {
      const next = { ...call };
      if (deniedCalls && deniedCalls.has(next.id)) {
        next.status = 'denied';
        next.result = next.result || null;
      } else if (!TERMINAL_CALL_STATUSES.has(next.status)) {
        next.status = 'interrupted';
        next.result = next.result || null;
      }
      return next;
    });
    return {
      kind: 'pi.assistant',
      model: [_assistantMessage(msg, session, ts)],
      data: { ts, tool_calls },
    };
  }
  return null;
}

async function importLegacySessions(runtime, sourceDir) {
  const { dir, ctx } = runtime;
  const source = sourceDir || dir;
  const sessionsJson = readLegacyRecords(path.join(source, 'sessions.json'), {}, (item) => item?.id);
  const approvals = readLegacyRecords(path.join(source, 'approvals.json'), {}, (item) => item?.status);
  const deniedCalls = new Set(
    Object.values(approvals)
      .filter((a) => a && a.status === 'pending')
      .map((a) => a.call_id),
  );
  const legacy = Object.values(sessionsJson);
  if (!legacy.length) return { imported: 0, skipped: 0 };
  legacy.sort((a, b) => (a.created_at || 0) - (b.created_at || 0));

  let imported = 0;
  let skipped = 0;
  for (const legacySession of legacy) {
    const done = await _importSession(runtime, source, legacySession, deniedCalls, ctx);
    if (done) imported += 1; else skipped += 1;
  }
  return { imported, skipped };
}

async function _importSession(runtime, sourceDir, legacySession, deniedCalls, ctx) {
  const { harness, SessionsDoc, convIndex } = runtime;
  const sessions = (await harness.snapshot(SessionsDoc, ctx))?.sessions || {};
  let record = Object.values(sessions).find((s) => s.legacy_id === legacySession.id);
  if (!record && sessions[legacySession.id]) record = sessions[legacySession.id];

  const messagesPath = path.join(sourceDir, 'messages', `${legacySession.id}.json`);
  const messages = readLegacyRecords(messagesPath, [], (item) => item?.role);

  if (!record) {
    const conv = await harness.createConversation({
      ownership: { kind: 'ownerless' },
      agent: { model: { provider: String(legacySession.provider || ''), modelId: String(legacySession.model || '') } },
    }, ctx);
    record = {
      id: String(legacySession.id),
      legacy_id: String(legacySession.id),
      conversationId: conv.id,
      title: String(legacySession.title || 'Conversación'),
      provider: String(legacySession.provider || ''),
      model: String(legacySession.model || ''),
      style: null,
      created_at: legacySession.created_at || Date.now(),
      updated_at: legacySession.updated_at || Date.now(),
      last_error: legacySession.last_error || null,
      import: { done: 0, total: messages.length },
    };
    await harness.commit(async (tx) => {
      const doc = await tx.doc(SessionsDoc);
      doc.sessions[record.id] = record;
    }, ctx);
    convIndex.set(conv.id, record.id);
  }
  if (!record.import || record.import.done >= messages.length) return false;

  const conv = await harness.conversation(record.conversationId, ctx);
  if (!conv) throw new Error('No se encontró la conversación donde importar el historial.');
  for (let i = record.import.done; i < messages.length; i++) {
    const entry = _entryFor(messages[i], record, deniedCalls);
    if (entry) {
      await conv.submit({ type: 'write', entry }, ctx);
    }
    await harness.commit(async (tx) => {
      const doc = await tx.doc(SessionsDoc);
      const current = doc.sessions[record.id];
      if (current) current.import = { done: i + 1, total: messages.length };
    }, ctx);
  }
  return true;
}

async function hasAgentData(dir) {
  try {
    return (await fs.promises.readdir(dir)).length > 0;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

module.exports = { apiForStyle: _apiFor, importLegacySessions, hasAgentData };
