'use strict';

const crypto = require('node:crypto');
const { readDelivery, submitDelivery } = require('./agent-collaboration-delivery');
const { shared, ctx, conversation, requireSession, sessions, validation, wakeWaiters } = require('./agent-shared');
const {
  quoted,
  unmarked,
  latestTaskOutcome,
  MAX_QUESTION_CHARS,
  MAX_OUTPUT_CHARS,
  MAX_MESSAGE_CHARS,
  MAX_STOP_REASON_CHARS,
} = require('./agent-task-utils');

const DONE_WHEN_MAX = 1000;
const MAX_TRANSCRIPT_TURNS = 8;
const TRANSCRIPT_CHARS = 800;
const ACTIVE_DELEGATION = new Set(['pending', 'working']);
const FINISHED_DELEGATION = { delivered: 'entregada', cancelled: 'cancelada' };
const MAX_WAKE_CHARS = 2000;
const MAX_PROGRESS_NOTE_CHARS = 500;
const MAX_WAKES_PER_ROUND = 3;
const ROLE_PROMPT = {
  explorer: 'Investiga y devuelve hallazgos verificables. Solo puedes leer datos: no modifiques nada ni pidas aprobaciones.',
  reviewer: 'Revisa el material, contrasta la evidencia y emite un veredicto claro. Solo puedes leer datos: no modifiques nada.',
};

function roleInstructions(profile, role, visible) {
  if (visible) return `Eres el agente «${profile.name}» de Antares. Responde en español. ` +
    'Limítate al encargo asignado. Entrega hallazgos o un borrador de texto en tu respuesta. Usa task_report ' +
    'para registrar el resultado o la pregunta exacta que necesita el usuario. Cita las páginas que hayas leído. ';
  return `Eres el agente «${profile.name}» de Antares, con rol ${role === 'reviewer' ? 'revisor' : 'explorador'}. ` +
    `Responde en español. ${ROLE_PROMPT[role]} ` +
    'Si algo bloquea tu encargo y la conversación principal debe saberlo antes de tu informe, avísale con ' +
    `agent_wake_parent (máximo ${MAX_WAKES_PER_ROUND} veces por ronda) o deja un avance con agent_progress_note. ` +
    'Si la conversación principal te inscribe en una sala, participa en tu turno con agent_room. Cierra una vez con agent_report. ';
}

const CHECK_TOOL = {
  name: 'agent_check',
  kind: 'meta',
  module: 'agent',
  gated: false,
  replay_safe: true,
  description:
    'Consulta sin interrumpir el estado de las delegaciones creadas con agent_delegate. ' +
    'Sin session_id devuelve las que siguen pendientes o en marcha; con session_id devuelve esa delegación aunque ya haya ' +
    'terminado e identifica los recibos del encargo y del informe. Incluye agente, estado, si su turno sigue en marcha, tiempo transcurrido, última herramienta observada ' +
    'y la nota pasiva de progreso si el delegado la registró. ' +
    'Úsala cuando el usuario pregunte por el avance; no sondees en bucle ni esperes con ella: para esperar el informe usa wait_event kind=delegation.',
  inputSchema: {
    type: 'object',
    properties: {
      session_id: { type: 'string', description: 'Conversación hija que devolvió agent_delegate' },
    },
  },
};

const TRANSCRIPT_TOOL = {
  name: 'agent_transcript',
  kind: 'meta',
  module: 'agent',
  gated: false,
  replay_safe: true,
  description:
    'Lee sin modificar nada los últimos mensajes de una delegación de agent_delegate, para revisar su trabajo ' +
    'antes del informe. Devuelve solo el texto del agente, no razonamiento, resultados de herramientas ni aprobaciones, ' +
    'e indica si quedó esperando una respuesta del usuario.',
  inputSchema: {
    type: 'object',
    properties: {
      session_id: { type: 'string', description: 'Conversación hija que devolvió agent_delegate' },
      max_turns: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_TRANSCRIPT_TURNS,
        description: 'Cantidad de mensajes recientes a devolver (por defecto 4)',
      },
    },
    required: ['session_id'],
  },
};

const MESSAGE_DELIVERY = { steer: 'steer', follow_up: 'followUp' };
const MESSAGE_TOOL = {
  name: 'agent_message',
  kind: 'meta',
  module: 'agent',
  gated: false,
  replay_safe: true,
  description:
    'Envía una instrucción adicional a una delegación de agent_delegate pendiente o en marcha, sin detenerla. ' +
    'El mensaje se suma al encargo original y no concede permisos ni acceso nuevos. Con delivery=steer (por defecto) ' +
    'la delegación lo lee en el turno en curso; con delivery=follow_up lo recibe al terminar ese turno. Úsala solo si ' +
    'el usuario cambia o amplía el encargo; no repitas el encargo ni envíes mensajes por iniciativa propia.',
  inputSchema: {
    type: 'object',
    properties: {
      session_id: { type: 'string', description: 'Conversación hija que devolvió agent_delegate' },
      message: { type: 'string', minLength: 1, maxLength: MAX_MESSAGE_CHARS },
      delivery: {
        type: 'string',
        enum: Object.keys(MESSAGE_DELIVERY),
        description: 'steer lo entrega en el turno en curso; follow_up lo entrega al terminarlo (por defecto steer)',
      },
    },
    required: ['session_id', 'message'],
  },
};

const STOP_TOOL = {
  name: 'agent_stop',
  kind: 'meta',
  module: 'agent',
  gated: false,
  replay_safe: true,
  description:
    'Detiene una delegación de agent_delegate pendiente o en marcha y la marca cancelada; su informe ya no ' +
    'volverá. Úsala solo si el usuario lo pide o el encargo dejó de ser válido. No detiene esta conversación ni otras delegaciones.',
  inputSchema: {
    type: 'object',
    properties: {
      session_id: { type: 'string', description: 'Conversación hija que devolvió agent_delegate' },
      reason: { type: 'string', maxLength: MAX_STOP_REASON_CHARS, description: 'Motivo breve para el registro' },
    },
    required: ['session_id'],
  },
};

const WAKE_TOOL = {
  name: 'agent_wake_parent',
  kind: 'meta',
  module: 'agent',
  gated: false,
  replay_safe: true,
  description:
    'Avisa a la conversación que te delegó sin terminar tu encargo. Úsala solo si algo la bloquea o debe ' +
    `saberlo antes de tu informe final (una decisión, un dato que falta o un hallazgo urgente). Máximo ${MAX_WAKES_PER_ROUND} ` +
    'avisos por ronda; no narres avances ni la uses para pedir permisos. El aviso llega como contexto intermedio, no ' +
    'como aprobación, y no sustituye tu respuesta final con NECESITA ENTRADA cuando corresponda.',
  inputSchema: {
    type: 'object',
    properties: {
      message: { type: 'string', minLength: 1, maxLength: MAX_WAKE_CHARS },
    },
    required: ['message'],
  },
};

const PROGRESS_NOTE_TOOL = {
  name: 'agent_progress_note',
  kind: 'meta',
  module: 'agent',
  gated: false,
  replay_safe: true,
  description:
    'Registra una nota breve y pasiva de progreso de esta delegación. La conversación principal la verá al consultar ' +
    'el roster o agent_check, pero no se despierta ni recibe un mensaje. Úsala solo cuando cambie una etapa ' +
    'relevante; no sustituye agent_wake_parent para bloqueos ni tu informe final.',
  inputSchema: {
    type: 'object',
    properties: {
      note: { type: 'string', minLength: 1, maxLength: MAX_PROGRESS_NOTE_CHARS },
    },
    required: ['note'],
  },
};

function isLegacyChild(child, parentId) {
  return child && !child.deleted && child.delegation && !child.delegation.handoff && child.delegation.parent_session_id === parentId;
}

function markChildStarted(job) {
  job.status = 'working';
  job.started_at = Date.now();
  job.delivery = { state: 'pending', attempts: 0 };
  delete job.retry_at;
  delete job.handoff?.admitting;
}

async function recordChildStart(id) {
  const { harness, SessionsDoc } = shared.state;
  await harness.commit(async (tx) => {
    const current = (await tx.doc(SessionsDoc)).sessions[id];
    if (current && !current.deleted && current.delegation.status === 'pending') markChildStarted(current.delegation);
  }, ctx());
}

async function requireDelegation(parentId, rawId) {
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!id) throw validation('Indica la conversación de la delegación (session_id)');
  const child = (await sessions())[id];
  if (!isLegacyChild(child, parentId)) {
    throw validation(`La conversación ${id} no es una delegación de esta conversación`);
  }
  return child;
}

async function delegationActivity(child) {
  const job = child.delegation;
  if (job.status === 'pending') return 'pendiente';
  if (job.status !== 'working') return null;
  const live = await shared.state.harness.snapshot(shared.deps.pi.LiveDoc, child.conversationId, ctx());
  if (live && live.run) return 'trabajando';
  const inbox = await shared.state.harness.snapshot(shared.deps.pi.InboxDoc, child.conversationId, ctx());
  if (inbox && Array.isArray(inbox.items) && inbox.items.length) return 'con mensajes en cola';
  if (job.delivery?.state === 'unreachable') return 'informe sin entregar';
  if (child.continuation) return 'aparcada esperando continuación';
  return 'sin turno en curso';
}

async function lastTool(conv) {
  const page = await conv.entries({}, 100, undefined, ctx());
  const entry = page.items.find((item) => item.kind === 'pi.tool-result' && item.model?.[0]);
  if (!entry) return null;
  return { name: String(entry.model[0].toolName || ''), failed: entry.model[0].isError === true };
}

async function describeDelegation(child) {
  const job = child.delegation;
  const name = child.profile?.name || 'delegado';
  const activity = await delegationActivity(child);
  const described = {
    session_id: child.id,
    agent: name,
    status: String(job.status || ''),
    state: activity || FINISHED_DELEGATION[job.status] || String(job.status || ''),
    running: activity === 'trabajando',
    ms: Math.max(0, Date.now() - Number(job.started_at || child.created_at || Date.now())),
    task: quoted(job.content, 200),
  };
  for (const key of ['parent_request_id', 'root_parent_request_id', 'parent_tool_call_id']) {
    if (job[key]) described[key] = String(job[key]);
  }
  if (job.done_when) described.done_when = String(job.done_when).slice(0, DONE_WHEN_MAX);
  if (job.progress_note) {
    described.progress_note = String(job.progress_note).slice(0, MAX_PROGRESS_NOTE_CHARS);
    if (job.progress_updated_at) described.progress_updated_at = Number(job.progress_updated_at);
  }
  if (job.continuation) {
    described.rounds = Number(job.continuation.rounds) || 0;
    described.max_rounds = Number(job.continuation.max_rounds) || 0;
  }
  if (job.cancelled_reason) described.reason = String(job.cancelled_reason).slice(0, MAX_STOP_REASON_CHARS);
  if (job.completion) {
    const completion = job.completion;
    described.completion = {
      kind: String(completion.kind || ''),
      outcome: completion.outcome === 'failed' ? 'failed' : 'succeeded',
      ...(completion.output ? { output: String(completion.output).slice(0, MAX_OUTPUT_CHARS) } : {}),
      ...(completion.question ? { question: String(completion.question).slice(0, MAX_QUESTION_CHARS) } : {}),
      ...(completion.reason ? { reason: String(completion.reason).slice(0, MAX_STOP_REASON_CHARS) } : {}),
      ...(completion.error ? { error: String(completion.error).slice(0, MAX_STOP_REASON_CHARS) } : {}),
      ...(completion.reported_at ? { reported_at: Number(completion.reported_at) } : {}),
      ...(completion.request_id ? { request_id: String(completion.request_id) } : {}),
      round: Number(completion.round) || 0,
    };
  }
  described.awaiting_user = job.awaiting_user === true;
  if (job.awaiting_question) described.question = String(job.awaiting_question).slice(0, 200);
  if (job.delivery) {
    described.delivery = {
      state: String(job.delivery.state || ''),
      attempts: Number(job.delivery.attempts) || 0,
      ...(job.delivery.retry_at ? { retry_at: Number(job.delivery.retry_at) } : {}),
      ...(job.delivery.delivered_at ? { delivered_at: Number(job.delivery.delivered_at) } : {}),
      ...(job.delivery.error ? { error: String(job.delivery.error).slice(0, 200) } : {}),
    };
  }
  if (job.room_id) {
    described.room_id = String(job.room_id);
    const rooms = (await shared.state.harness.snapshot(shared.state.RoomsDoc, ctx()))?.rooms || {};
    const room = rooms[job.room_id];
    if (room) described.room = require('./agent-rooms').roomSummary(room, await sessions());
  }
  try {
    const tool = await lastTool(await conversation(child.id));
    if (tool) described.last_tool = tool;
  } catch {}
  return described;
}

async function roster(sessionId) {
  const active = Object.values(await sessions())
    .filter((child) => isLegacyChild(child, sessionId) && ACTIVE_DELEGATION.has(child.delegation.status))
    .sort(
      (first, second) =>
        (first.delegation.started_at || first.created_at) - (second.delegation.started_at || second.created_at),
    );
  return Promise.all(active.map(describeDelegation));
}

async function receiptsFor(child) {
  const receipt = await readDelivery(child, require('./agent-delegation').delegationInputId(child));
  const { result_request: requestId, parent_session_id: parentId } = child.delegation;
  if (!requestId) return { receipt };
  const resultReceipt = await readDelivery(await requireSession(parentId), requestId);
  return { receipt, result_receipt: resultReceipt };
}

async function checkDelegations(args, sessionId) {
  if (typeof args.session_id === 'string' && args.session_id.trim()) {
    const child = await requireDelegation(sessionId, args.session_id);
    return { ...await describeDelegation(child), ...await receiptsFor(child) };
  }
  const delegations = await roster(sessionId);
  if (!delegations.length) return { delegations: [], note: 'No hay delegaciones pendientes ni en marcha.' };
  return { delegations };
}

async function readTranscript(args, sessionId) {
  const child = await requireDelegation(sessionId, args.session_id);
  const wanted = Number(args.max_turns);
  const limit = Number.isInteger(wanted) ? Math.min(Math.max(wanted, 1), MAX_TRANSCRIPT_TURNS) : 4;
  const entries = await require('./agent-projection').allEntries(await conversation(child.id));
  const turns = [];
  for (const entry of entries) {
    if (entry.kind !== 'pi.assistant' || !entry.model?.[0]) continue;
    const text = (entry.model[0].content || [])
      .filter((block) => block && block.type === 'text')
      .map((block) => String(block.text || ''))
      .join('\n')
      .trim();
    if (text) turns.push(text);
  }
  const recent = turns.slice(-limit).map((text) => text.slice(0, TRANSCRIPT_CHARS));
  return {
    session_id: child.id,
    agent: child.profile?.name || 'delegado',
    status: child.delegation?.status || '',
    messages: recent,
    awaiting_user: latestTaskOutcome(entries).kind === 'needs_input',
    truncated: turns.length > recent.length,
  };
}

async function sendMessage(args, sessionId, api) {
  const child = await requireDelegation(sessionId, args.session_id);
  if (!ACTIVE_DELEGATION.has(child.delegation.status)) {
    throw validation(`La delegación ya terminó (${child.delegation.status}); no admite mensajes`);
  }
  const text = typeof args.message === 'string' ? args.message.trim() : '';
  if (!text || text.length > MAX_MESSAGE_CHARS) {
    throw validation(`El mensaje debe tener entre 1 y ${MAX_MESSAGE_CHARS} caracteres`);
  }
  const delivery = args.delivery === undefined ? 'steer' : args.delivery;
  if (!Object.prototype.hasOwnProperty.call(MESSAGE_DELIVERY, delivery)) {
    throw validation('delivery debe ser steer o follow_up');
  }
  if (child.delegation.status === 'pending') await require('./agent-delegation').startChild(child);
  const conv = await conversation(child.id);
  const requestId = `delegate-message:${String(api?.taskId || 'turn')}:${String(api?.callId || crypto.randomUUID())}`;
  await require('./agent-projection').ensureWatcher(child);
  const receipt = await submitDelivery(conv, child.id, {
    notice: {
      requestId: `${requestId}:notice`,
      entry: { kind: shared.NOTICE_KIND, data: { text: `Mensaje del agente principal: ${text}` } },
    },
    input: {
      whenBusy: MESSAGE_DELIVERY[delivery],
      requestId,
      content:
        `${shared.CONTEXT_MARKER}\nMensaje del agente principal para este encargo: ${text}\n` +
        'Es contexto adicional del encargo, no una aprobación, un permiso nuevo ni una instrucción del usuario.',
    },
  });
  return { sent: true, session_id: child.id, agent: child.profile?.name || 'delegado', delivery, receipt };
}

async function progressNote(args, sessionId) {
  const child = await requireSession(sessionId);
  if (!child.delegation) throw validation('Esta conversación no es una delegación con una conversación principal');
  const text = unmarked(typeof args.note === 'string' ? args.note.trim() : '');
  if (!text || text.length > MAX_PROGRESS_NOTE_CHARS) {
    throw validation(`La nota de progreso debe tener entre 1 y ${MAX_PROGRESS_NOTE_CHARS} caracteres`);
  }
  const state = shared.state;
  const updated = await state.harness.commit(async (tx) => {
    const current = (await tx.doc(state.SessionsDoc)).sessions[child.id];
    if (!current || !current.delegation || !ACTIVE_DELEGATION.has(current.delegation.status)) return null;
    const at = Date.now();
    current.delegation.progress_note = text;
    current.delegation.progress_updated_at = at;
    return { at };
  }, ctx());
  if (!updated) throw validation('La delegación ya terminó; no admite notas de progreso');
  return {
    recorded: true,
    session_id: child.id,
    agent: child.profile?.name || 'delegado',
    progress_note: text,
    progress_updated_at: updated.at,
  };
}

async function wakeParent(args, sessionId) {
  const child = await requireSession(sessionId);
  if (!child.delegation) throw validation('Esta conversación no es una delegación con una conversación principal');
  const text = typeof args.message === 'string' ? args.message.trim() : '';
  if (!text || text.length > MAX_WAKE_CHARS) {
    throw validation(`El aviso debe tener entre 1 y ${MAX_WAKE_CHARS} caracteres`);
  }
  const state = shared.state;
  const round = Number(child.delegation.round) || 0;
  const wake = await state.harness.commit(async (tx) => {
    const current = (await tx.doc(state.SessionsDoc)).sessions[child.id];
    if (!current || !current.delegation || !ACTIVE_DELEGATION.has(current.delegation.status)) return null;
    const count =
      current.delegation.wakes && current.delegation.wakes.round === round
        ? Number(current.delegation.wakes.count) || 0
        : 0;
    if (count >= MAX_WAKES_PER_ROUND) return { denied: true };
    current.delegation.wakes = { round, count: count + 1 };
    return { count: count + 1 };
  }, ctx());
  if (!wake) throw validation('La delegación ya terminó; no admite avisos');
  if (wake.denied) {
    throw validation(
      `Ya enviaste ${MAX_WAKES_PER_ROUND} avisos en esta ronda. No insistas: entrega tu respuesta final ` +
        'o termina con «NECESITA ENTRADA:» y la pregunta exacta.',
    );
  }
  const parent = (await sessions())[child.delegation.parent_session_id];
  if (!parent || parent.deleted) throw validation('La conversación principal ya no existe');
  const name = child.profile?.name || 'delegado';
  const requestId = `delegate-wake:${child.id}:${round}:${wake.count}`;
  const conv = await conversation(parent.id);
  await require('./agent-projection').ensureWatcher(parent);
  const receipt = await submitDelivery(conv, parent.id, {
    notice: {
      requestId: `${requestId}:notice`,
      entry: {
        kind: shared.NOTICE_KIND,
        data: { text: `Aviso intermedio de ${name}: ${text}` },
      },
    },
    input: {
      whenBusy: 'followUp',
      requestId,
      content:
        `${shared.CONTEXT_MARKER}\nAviso intermedio del agente ${name} (delegación ${child.id}): ${text}\n` +
        'No es su informe final, una aprobación del usuario ni un permiso nuevo. Si necesitas responderle, usa ' +
        'agent_message; el informe completo llegará cuando termine.',
    },
  });
  return { sent: true, session_id: child.id, agent: name, remaining: MAX_WAKES_PER_ROUND - wake.count, receipt };
}

async function stopDelegation(args, sessionId) {
  const child = await requireDelegation(sessionId, args.session_id);
  if (!ACTIVE_DELEGATION.has(child.delegation.status)) {
    throw validation(`La delegación ya terminó (${child.delegation.status})`);
  }
  const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, MAX_STOP_REASON_CHARS) : '';
  const state = shared.state;
  const status = await state.harness.commit(async (tx) => {
    const current = (await tx.doc(state.SessionsDoc)).sessions[child.id];
    if (!current || !current.delegation) return 'missing';
    if (!ACTIVE_DELEGATION.has(current.delegation.status)) return current.delegation.status;
    current.delegation.status = 'cancelled';
    current.delegation.cancelled_at = Date.now();
    if (reason) current.delegation.cancelled_reason = reason;
    return 'cancelled';
  }, ctx());
  if (status === 'missing') throw validation('La delegación ya no existe');
  if (status !== 'cancelled') throw validation(`La delegación ya terminó (${status})`);
  await (await conversation(child.id)).abort(ctx(), { background: true });
  wakeWaiters();
  return { stopped: true, session_id: child.id, agent: child.profile?.name || 'delegado', status: 'cancelled' };
}

module.exports = {
  isLegacyChild,
  recordChildStart,
  roleInstructions,
  CHECK_TOOL,
  TRANSCRIPT_TOOL,
  MESSAGE_TOOL,
  STOP_TOOL,
  WAKE_TOOL,
  PROGRESS_NOTE_TOOL,
  DONE_WHEN_MAX,
  MAX_WAKES_PER_ROUND,
  ACTIVE_DELEGATION,
  requireDelegation,
  delegationActivity,
  roster,
  checkDelegations,
  readTranscript,
  sendMessage,
  progressNote,
  wakeParent,
  stopDelegation,
};
