'use strict';

const { EventEmitter, once } = require('node:events');
const { assert, finish } = require('./helpers/harness');
const { shared } = require('../electron/agent-shared');
const { notifyChanged, profileReply, projectMessages, transcriptEntries, transcriptAround, searchTranscript, transcriptOrigin } = require('../electron/agent-projection');
const { resolveToolApproval } = require('../electron/agent-tool-approval');

shared.deps = {
  chord: { BACKGROUND_CONTEXT: {} }, pi: { UsageDoc: {} },
  bridge: async () => ({ approvals: [], dispatches: [] }),
};
shared.state = { harness: { snapshot: async () => ({ models: {} }) } };

async function project(contents) {
  const entries = contents.map((content, index) => ({ kind: 'pi.user', id: String(index),
    model: [{ role: 'user', content, timestamp: index + 1 }] }));
  return (await projectMessages({ entries: async () => ({ items: entries.reverse() }) },
    { id: 'session', conversationId: 'conversation' })).messages;
}

async function testApprovalProjection(channel) {
  const session = { id: channel + '-session', conversationId: channel + '-conversation' };
  const call = channel === 'memory'
    ? { id: 'forget-call', name: 'memory_forget', arguments: { query: 'Mirador Azul' } }
    : { id: 'terminal-call', name: 'shell_run', arguments: { command: 'Get-Location' } };
  const approval = { id: 'terminal-approval', call_id: call.id, session_id: session.id, method: call.name,
    channel, status: 'pending' };
  const recovered = { ...approval, id: 'recovered', call_id: 'previous-call' };
  const conv = { agent: async () => ({ tools: [{ name: call.name }] }) };
  const entries = [{ kind: 'pi.assistant', id: 1,
    model: [{ role: 'assistant', content: [{ ...call, type: 'toolCall' }] }] }];
  const projectApproval = () => projectMessages(conv, session, entries);
  const pending = async () => (await require('../electron/agent-runtime').handlers.agent_turn_status({
    session_id: session.id,
  })).pending_approvals;
  const readGate = Promise.withResolvers();
  const readStarted = Promise.withResolvers();
  const held = Promise.withResolvers();
  const deciding = Promise.withResolvers();
  let readInFlight = false;
  let request;
  const originalBridge = shared.deps.bridge;
  const originalHarness = shared.state.harness;
  shared.state.harness = {
    snapshot: async () => ({ sessions: { [session.id]: session }, models: {} }),
    conversation: async () => conv,
  };
  shared.deps.bridge = async (method, params) => {
    if (method === 'agent_internal_approval_ensure') {
      request = { ...approval, call_id: params.call_id };
      return { approval: { ...request } };
    }
    if (method === 'agent_internal_approval_decide') {
      deciding.resolve();
      await held.promise;
      request.status = params.approve ? 'approved' : 'denied';
      return { approval: { ...request, source: params.source } };
    }
    if (method === 'agent_internal_approval_status') return { approval: { ...request } };
    if (method !== 'agent_internal_approvals_pending') return originalBridge(method, params);
    const approvals = [recovered, ...(request?.status === 'pending' ? [{ ...request }] : [])];
    if (readInFlight) {
      readInFlight = false;
      readStarted.resolve();
      await readGate.promise;
    }
    return { approvals };
  };
  const spec = { kind: 'backend', name: call.name, gated: true, channel,
    module: channel === 'terminal' ? 'computer' : 'agent' };
  const run = (mode, securityReviewWithModel, waitForDecision) => {
    session.permission_mode = mode;
    return resolveToolApproval(
      { NEVER_AUTO_APPROVE: new Set(), callKey: (sid, id) => `${sid}:${id}`, webAlwaysAllowed: () => false,
        securityReviewWithModel, waitForDecision },
      { call, spec, session, sessionId: session.id, enabledName: call.name },
      { mode, channel, scopedRules: [] },
      { conversationId: session.conversationId, taskId: 'run' },
      {},
    );
  };
  const reach = (checkpoint, operation) => Promise.race([
    checkpoint.promise,
    operation.then(() => { throw new Error('La operación terminó antes del punto de control'); }),
  ]);
  try {
    const auto = run('full');
    await reach(deciding, auto);
    const during = await projectApproval();
    assert(during.pending.map((item) => item.id).join() === recovered.id,
      'el chat conserva la solicitud recuperada y oculta la solicitud que Acceso completo está resolviendo');
    readInFlight = true;
    const staleRead = projectApproval();
    await reach(readStarted, staleRead);
    held.resolve();
    assert(await auto === undefined && request.status === 'approved', 'la autorización automática sigue funcionando');
    readGate.resolve();
    assert((await staleRead).pending.map((item) => item.id).join() === recovered.id,
      'una respuesta atrasada de Python no vuelve a publicar la solicitud ya resuelta');

    const reviewStarted = Promise.withResolvers();
    const review = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    const manualDecision = Promise.withResolvers();
    const manual = run('ask', () => {
      reviewStarted.resolve();
      return review.promise;
    }, () => {
      waiting.resolve();
      return manualDecision.promise;
    });
    await reach(reviewStarted, manual);
    shared.live.set(session.conversationId, {});
    assert((await pending()).map((item) => item.id).join() === recovered.id,
      'el estado del turno oculta la aprobación durante la revisión de ' + channel);
    assert((await projectApproval()).pending.map((item) => item.id).join() === recovered.id,
      'el chat oculta la tarjeta durante la revisión de ' + channel);
    review.resolve('{"verdict":"caution","reason":"Revisar el comando"}');
    await reach(waiting, manual);
    const ready = await projectApproval();
    assert((await pending()).some((item) => item.id === approval.id), 'el turno publica la aprobación ya revisada');
    assert(ready.pending.some((item) => item.id === approval.id && item.security_review?.verdict === 'caution'),
      'la solicitud manual aparece con el resultado de la revisión');
    request.status = 'denied';
    manualDecision.resolve();
    assert((await manual).block === 'El usuario rechazó esta acción. No la repitas ni la ejecutes por otra vía.', 'rechazar sigue bloqueando la acción');
    assert((await projectApproval()).pending.map((item) => item.id).join() === recovered.id,
      'la tarjeta manual se retira al resolver la solicitud');
  } finally {
    shared.deps.bridge = originalBridge;
    shared.state.harness = originalHarness;
    shared.live.delete(session.conversationId);
    shared.approvalsByCall.delete(`${session.id}:${call.id}@task:run`);
    shared.convToSession.delete(session.conversationId);
  }
}

async function testProfileReads() {
  const reply = { kind: 'pi.assistant', model: [{ content: 'Respuesta', timestamp: 42 }] };
  const history = Array(49).fill({ kind: 'pi.tool-result' });
  const read = async (index, periods) => {
    const records = history.with(index, reply);
    let fetched = 0;
    const result = await profileReply({ entries: async (_query, limit, cursor) => {
      const start = cursor?.after ?? 0;
      const items = records.slice(start, start + limit);
      fetched += items.length;
      return { items, next: start + limit < records.length ? { after: start + limit } : undefined };
    } }, periods);
    return { result, fetched };
  };
  const latest = await read(0);
  assert(latest.result.text === 'Respuesta' && latest.fetched === 1, 'la vista previa solo lee la última respuesta');
  assert((await read(47)).result.at === 42, 'sigue el cursor hasta la última entrada permitida');
  const outside = await read(48);
  assert(outside.result === null && outside.fetched === 48, 'no amplía el historial de la vista previa');
  history[12] = { kind: 'pi.assistant', model: [{ content: 'Anterior', timestamp: 10 }] };
  assert((await read(9, [[40, 44]])).result === null, 'una respuesta privada detiene la búsqueda entre páginas');
}

async function testEffectReads() {
  const original = shared.deps.bridge;
  const receipts = [{ call_id: 'call@task:1', method: 'test', status: 'succeeded' }];
  let reads = 0;
  shared.deps.bridge = async (method, params) => {
    if (method !== 'agent_internal_effects') return original(method, params);
    reads++;
    return { dispatches: receipts };
  };
  try {
    const entries = [{ kind: 'pi.assistant', id: 1,
      model: [{ content: [{ type: 'toolCall', id: 'call', name: 'test' }] }] }];
    const call = async () => (await projectMessages({}, { id: 's', conversationId: 'c' }, entries)).messages[0].tool_calls[0];
    await project(['Texto']);
    await call();
    assert(reads === 0, 'sin resultados no se llevan a memoria los recibos de la sesión');
    entries.push({ kind: 'pi.tool-result', model: [{ toolCallId: 'call', content: 'ok' }] });
    assert((await call()).dispatch_id === 'call@task:1' && reads === 1, 'recupera el recibo de la acción terminada');
    receipts.push({ ...receipts[0], call_id: 'call@task:2' });
    assert((await call()).dispatch_id === null, 'descarta recibos ambiguos');
    receipts.pop();
    receipts[0].status = 'failed';
    receipts.push({ call_id: 'call#read-retry@task:2', method: 'test', status: 'succeeded' });
    assert(!(await call()).recovered, 'no confunde intentos de otra tarea');
    receipts[1].call_id = 'call#read-retry@task:1';
    const retried = await call();
    assert(retried.recovered && retried.result === 'ok', 'señala el reintento de lectura y conserva el resultado');
  } finally {
    shared.deps.bridge = original;
  }
}

async function testProjectionPrecedence() {
  const session = { id: 'live-history', conversationId: 'live-history' };
  const entries = [{ kind: 'pi.assistant', id: 10, model: [{ content: [{ type: 'toolCall', id: 'same', name: 'test' }] }] }];
  const current = async (historical = false) =>
    (await projectMessages({}, session, entries, historical)).messages[0].tool_calls[0];
  shared.live.set(session.conversationId, { run: true, tools: [{ callId: 'same', status: 'running', output: 'avance', startedAt: 42 }] });
  try {
    const live = await current();
    assert(live.status === 'running' && live.output === 'avance' && live.started_at === 42, 'proyecta progreso en vivo');
    const past = await current(true);
    assert(past.status === 'interrupted' && !past.output && !past.started_at, 'el historial no hereda el progreso');
    entries.push({ id: 11, kind: 'pi.tool-result', model: [{ toolCallId: 'same', isError: true, content: 'detenido' }],
      data: { diagnostics: [{ code: 'aborted' }] } });
    const aborted = await current();
    assert(aborted.status === 'interrupted' && aborted.result === 'detenido' && !aborted.output, 'el resultado gana al progreso');
    entries.push({ id: 12, seq: 2, kind: 'pi.tool-result', model: [{ toolCallId: 'same', content: '{"submitted":true}' }] });
    assert((await current()).status === 'submitted' && (await current(true)).status === 'submitted', 'no presenta una entrega sin confirmar como terminada');
  } finally {
    shared.live.delete(session.conversationId);
  }
}

async function testProgressReconnection() {
  const { applyEvent, partialText, liveFor } = require('../electron/agent-projection');
  const session = { id: 'progress', conversationId: 'progress' };
  const emit = event => applyEvent('progress', event);
  const start = { type: 'tool_execution_start', seq: 1, toolName: 'fs_read', toolCallId: 'r' };
  try {
    emit(start);
    const startedAt = liveFor('progress').tools[0].startedAt;
    emit({ ...start, toolCallId: 's' });
    emit({ ...start, seq: 3, type: 'tool_execution_update', output: { set: 'datos' } });
    emit({ type: 'snapshot', tools: [
      { callId: 's', seq: 2, status: 'running' },
      { callId: 'r', seq: 2, status: 'running', output: 'anterior' },
    ] });
    const slots = liveFor('progress').tools;
    assert(slots.length === 2 && slots[0].callId === 'r' && slots[0].output === 'datos' && slots[0].startedAt === startedAt,
      'la reconexión conserva la primera posición, el inicio y la última actualización de cada llamada');
    emit({ type: 'message_start', message: { role: 'assistant', content: [{ type: 'text', text: '' }] }, seq: 1 });
    const delta = { type: 'message_update', changes: [{ type: 'text_delta', contentIndex: 0, delta: 'Avance' }], seq: 2 };
    emit(delta);
    emit(delta);
    assert(partialText('progress') === 'Avance', 'un delta repetido no duplica el mensaje');
    const user = (id, timestamp) => ({ kind: 'pi.user', id, model: [{ content: 'Sigue', timestamp }] });
    const call = { type: 'toolCall', id: 'r', name: 'fs_read' };
    const assistant = { kind: 'pi.assistant', id: 2, model: [{ timestamp: 3000, content: [call, call] }] };
    const entries = [user(1, 1000), assistant, user(3, 13000),
      { kind: 'pi.assistant', id: 4, model: [{ timestamp: 14000, content: [{ ...call, id: 's' }] }] },
      { kind: 'pi.assistant', id: 5, model: [{ timestamp: 52000, content: [{ type: 'text', text: 'Listo' }] }] }];
    const read = async () => (await projectMessages({}, session, entries)).messages;
    const messages = await read();
    assert(messages[1].tool_calls.length === 1 && messages[1].duration_ms === 12000,
      'cada corrección cierra el tramo anterior');
    entries.push({ ...entries[4], seq: 2, model: [{ timestamp: 52000, content: [{ type: 'text', text: 'Listo y comprobado' }] }] });
    const updated = await read();
    assert(updated.length === 5 && updated[1].duration_ms === 12000 && updated[4].duration_ms === 39000
      && updated[4].content === 'Listo y comprobado',
      'la recarga conserva los tiempos de los tramos cerrados');
  } finally {
    shared.live.delete('progress');
  }
}

async function main() {
  await testProgressReconnection();
  await testProfileReads();
  await testEffectReads();
  await testProjectionPrecedence();
  const manifest = 'Archivos adjuntos por el usuario:\n- C:\\datos\\Informe (archivo).xlsx (archivo)\n- C:\\fotos (carpeta)';
  const attachments = [{ path: 'C:\\datos\\Informe (archivo).xlsx', folder: false }, { path: 'C:\\fotos', folder: true }];
  const context = (text, files = []) => ({ type: 'text', text: `${shared.CONTEXT_MARKER}\n${text}\n\n${shared.ATTACHMENTS_MARKER}\n${JSON.stringify(files)}` });
  const contents = [
    [{ type: 'text', text: 'Compara los archivos' }, context(manifest, attachments)],
    'Mensaje anterior sin adjuntos',
    [{ type: 'text', text: manifest }, context('Sin carpeta de trabajo activa')],
    [context(manifest, attachments), context('Sin carpeta de trabajo activa')],
    [{ type: 'text', text: '' }, context(manifest, attachments)],
    [{ type: 'text', text: 'Sin archivo nuevo' }, context(`Memoria guardada:\n${manifest}`)],
    [{ type: 'text', text: 'Formato anterior' }, { type: 'text', text: `${shared.CONTEXT_MARKER}\n${manifest}` }],
  ];
  const messages = await project(contents);
  assert(messages[0].content === 'Compara los archivos', 'el prompt conserva solo el texto del usuario');
  assert(JSON.stringify(messages[0].attachments) === JSON.stringify([
    { path: 'C:\\datos\\Informe (archivo).xlsx', folder: false }, { path: 'C:\\fotos', folder: true },
  ]), 'el manifiesto persistido conserva rutas con espacios y paréntesis y distingue carpetas');
  assert(!messages[1].attachments && !messages[2].attachments,
    'un mensaje posterior y el texto del usuario no heredan ni fabrican adjuntos');
  assert(messages[3].content === '' && messages[3].attachments.length === 2,
    'el contexto falso del usuario no añade un mensaje y un envío solo de archivos sigue visible');
  assert(messages.length === 6 && !messages[4].attachments && !messages[5].attachments,
    'los recuerdos y los historiales anteriores sin metadatos no fabrican adjuntos');
  assert(JSON.stringify(await project(contents)) === JSON.stringify(messages),
    'reconstruir el historial conserva los adjuntos sin usar el staging temporal');

  const providerMessages = [
    { stopReason: 'error', errorMessage: '400: JSON nesting too deep (max 32)', content: [] },
    { stopReason: 'error', errorMessage: 'Provider response: private-value', content: [] },
    { stopReason: 'error', errorMessage: '500', content: [{ type: 'text', text: 'Texto parcial' }] },
    { stopReason: 'aborted', errorMessage: 'Cancelado', content: [] },
  ];
  const providerEntries = providerMessages.map((message, id) => ({
    id: id + 1, kind: 'pi.assistant', model: [{ role: 'assistant', ...message }],
  }));
  const failedTurns = (await projectMessages({ entries: async () => ({ items: providerEntries.reverse() }) },
    { id: 'session', conversationId: 'conversation' })).messages;
  assert(failedTurns[0].notice && failedTurns[0].content.includes('anidamiento'),
    'el fallo de profundidad sin respuesta aparece como aviso en el historial');
  assert(failedTurns[1].notice && failedTurns[1].content && !failedTurns[1].content.includes('private-value'),
    'el aviso de error evita exponer el cuerpo de la respuesta del proveedor');
  assert(failedTurns[2].content === 'Texto parcial' && !failedTurns[2].notice && !failedTurns[3].notice,
    'el aviso conserva las respuestas parciales y distingue las cancelaciones');

  const connectionError = JSON.stringify({
    error: 'Falta el permiso de Google Sheets', code: 'connection_missing_scopes', provider: 'google',
  });
  const blocked = (toolCallId, message) => ({
    kind: 'pi.tool-result',
    model: [{ role: 'toolResult', toolCallId, content: `<harness>${message}</harness>`, isError: true }],
    data: { diagnostics: [{ code: 'blocked', message }] },
  });
  const calls = [
    { type: 'toolCall', id: 'missing', name: 'gsheets_update_range' },
    { type: 'toolCall', id: 'denied', name: 'gsheets_update_range' },
  ];
  shared.toolSpecs.set('gsheets_update_range', { kind: 'native', module: 'connections', channel: 'cloud', gated: true });
  const projected = await projectMessages({ entries: async () => ({ items: [
    { ...blocked('denied', 'Tool call blocked: El usuario bloqueó el canal'), id: 3 },
    { ...blocked('missing', `Tool call blocked: ${connectionError}`), id: 2 },
    { kind: 'pi.assistant', id: 1, model: [{ role: 'assistant', content: calls }] },
  ] }) }, { id: 'session', conversationId: 'conversation' });
  const cloudCalls = projected.messages.flatMap((message) => message.tool_calls || []);
  assert(cloudCalls[0]?.result === connectionError && cloudCalls[0].status === 'denied',
    'el motivo estructurado de la conexión se recupera del resultado persistido sin crear una aprobación');
  assert(cloudCalls[1]?.result.includes('<harness>') && cloudCalls[1].status === 'denied',
    'una denegación de permisos conserva el diagnóstico normal');
  const entries = Array.from({ length: 250 }, (_, index) => ({
    id: index + 1, kind: index % 3 === 0 ? 'pi.user' : 'pi.assistant',
    model: [{ content: index === 11 ? 'Buscar entrega antigua' : 'Otro mensaje' }],
  })).reverse();
  let reads = 0;
  const conv = { entries: async ({ minEntryId = 0, maxEntryId = Infinity }, limit, cursor) => {
    reads += 1;
    const eligible = entries.filter((entry) =>
      entry.id >= minEntryId && entry.id <= maxEntryId && (!cursor || entry.id < cursor.after));
    const items = eligible.slice(0, limit);
    return eligible.length > limit ? { items, next: { after: items.at(-1).id } } : { items };
  } };
  const latest = await transcriptEntries(conv);
  const previous = await transcriptEntries(conv, latest.before);
  assert(reads === 2 && latest.entries[0].kind === 'pi.user' && previous.entries[0].kind === 'pi.user',
    'carga páginas acotadas sin empezar en mitad de un turno');
  assert(previous.entries.at(-1).id + 1 === latest.entries[0].id, 'el cursor no repite ni omite entradas');
  const found = await searchTranscript(conv, 'entrega antigua');
  assert(found.matches.length === 1 && found.matches[0].id === 12 && !found.truncated,
    'busca una respuesta fuera de la página reciente');
  const around = await transcriptAround(conv, 11);
  assert(around.entries.at(-1).id === 12 && around.entries[0].id === 1, 'el salto incluye todo el turno del resultado');
  const longTurn = entries.map((entry) => ({ ...entry, kind: entry.id === 1 ? 'pi.user' : 'pi.assistant' }));
  const long = { entries: async (_query, limit, cursor) => {
    const eligible = longTurn.filter((entry) => !cursor || entry.id < cursor.after);
    const items = eligible.slice(0, limit);
    return eligible.length > limit ? { items, next: { after: items.at(-1).id } } : { items };
  } };
  const wholeTurn = await transcriptEntries(long);
  assert(wholeTurn.entries.length === longTurn.length && wholeTurn.before === null,
    'sigue el cursor de SQLite hasta encontrar el inicio de un turno largo');
  const history = [
    { id: 5, kind: shared.NOTICE_KIND, data: { handoff: { task_id: 't1' } } },
    { id: 4, kind: 'pi.tool-result', model: [{ toolCallId: 'call', content: '{"artifact":{"id":"a1"}}' }] },
    { id: 3, kind: 'pi.assistant', model: [{ content: [{ type: 'toolCall', id: 'call' }] }] },
  ];
  const records = { entries: async (_query, _limit, cursor) => cursor
    ? { items: history.slice(2) }
    : { items: history.slice(0, 2), next: { after: 4 } } };
  assert(await transcriptOrigin(records, 'artifact', 'a1') === 3, 'el entregable apunta al asistente que llamó la herramienta');
  assert(await transcriptOrigin(records, 'task', 't1') === 5, 'el encargo apunta a su aviso de derivación');

  const notices = new EventEmitter();
  shared.notify = (method, payload) => notices.emit(method, payload);
  shared.convToSession.set('conversation-stream', 'session-stream');
  shared.live.set('conversation-stream', {
    generation: { message: { role: 'assistant', content: [{ type: 'text', text: 'Hola parcial' }] } },
    tools: [],
    inbox: [],
  });

  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(), 2000);
  try {
    let change = once(notices, 'agent.changed', { signal: deadline.signal });
    notifyChanged('conversation-stream', true);
    const nextTick = new Promise((resolve) => setTimeout(() => resolve(false), 0));
    assert(await Promise.race([change.then(() => true), nextTick]), 'el primer texto sale sin esperar al lote de 90 ms');
    const [streamed] = await change;
    assert(streamed.session_id === 'session-stream' && streamed.revision === 1 && streamed.partial?.content === 'Hola parcial',
      'un tramo de streaming notifica el parcial con su revisión');

    change = once(notices, 'agent.changed', { signal: deadline.signal });
    notifyChanged('conversation-stream', true);
    notifyChanged('conversation-stream');
    notifyChanged('conversation-stream', true);
    const [structural] = await change;
    assert(structural.revision === 2 && !('partial' in structural),
      'un cambio estructural dentro del debounce exige recarga aunque lleguen más tramos');
  } finally {
    clearTimeout(timeout);
  }
  await testApprovalProjection('memory');
  await testApprovalProjection('terminal');
  finish();
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
