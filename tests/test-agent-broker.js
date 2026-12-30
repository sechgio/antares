'use strict';

const { open, createSession, waitFor, waitIdle } = require('./helpers/agent-broker-session');
const { assert, finish } = require('./helpers/harness');
const runtime = require('../electron/agent-runtime');
const toolDispatch = require('../electron/agent-tool-dispatch');
const { ctx, shared } = require('../electron/agent-shared');

async function main() {
  const { fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');

  {
    const { state } = await open([
      ...['acceso.txt', 'privado.txt'].map((path) =>
        fauxAssistantMessage([fauxToolCall('fs_read', { path })], { stopReason: 'toolUse' })),
      fauxAssistantMessage('fin'),
      fauxAssistantMessage([fauxToolCall('fs_read', { path: 'acceso.txt' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('fin'),
    ]);
    const session = await createSession();
    const setLevel = (level) => runtime.handlers.agent_session_rules_set({
      id: session.id, tool_rules: [{ scope: 'tool', target: 'fs_read', level }],
    });
    await setLevel('auto_review');
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'lee' });
    assert(await waitIdle(session.id), 'la comprobación de acceso termina');
    assert(state.dispatches.length === 1 && state.dispatches[0].approval_source === 'smart',
      'solo la lectura autorizada pasa la revisión');
    assert(state.approvals.size === 1, 'una ruta rechazada no deja una aprobación pendiente');
    await setLevel('blocked');
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'repite' });
    assert(await waitIdle(session.id) && state.dispatches.length === 1, 'bloquear impide incluso la lectura autorizada');
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      ...['nota.txt', 'ejecutable.cmd', 'otro.txt'].map((path) =>
        fauxAssistantMessage([fauxToolCall('fs_write', { path, content: 'x' })], { stopReason: 'toolUse' })),
      fauxAssistantMessage('fin'),
    ]);
    const session = await createSession();
    const tool_rules = [{ scope: 'tool', target: 'fs_write', level: 'auto_review' }];
    await runtime.handlers.agent_session_rules_set({ id: session.id, rules: { files: 'deny' }, tool_rules });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'escribe' });
    assert(await waitFor(() => state.approvals.size === 2), 'la operación incierta llega a la tarjeta');
    assert(state.dispatches.length === 1 && state.dispatches[0].approval_source === 'smart',
      'solo se ejecuta la creación de texto revisada');
    shared.securityReviewProvider = async () => ({ verdict: 'block', reason: 'riesgo' });
    try {
      await runtime.handlers.agent_deny({ approval_id: [...state.approvals.values()][1].id });
      assert(await waitIdle(session.id), 'el revisor puede denegar una acción de bajo riesgo');
      assert(state.dispatches.length === 1 && [...state.approvals.values()][2]?.source === 'reviewer',
        'un veto del revisor impide el despacho');
      const log = (await require('../electron/turn-log').listTurns({ session: session.id })).at(-1);
      const decisions = log?.permission_decisions || [];
      assert(decisions.map((row) => row.decision).join() === 'allow,escalate,deny' &&
        decisions.every((row) => row.reason && row.source === 'tool' && row.level === 'auto_review'),
      'la bitácora registra decisión, motivo, nivel y origen de cada llamada');
    } finally {
      shared.securityReviewProvider = null;
      await runtime.shutdown();
    }
  }

  {
    await open([]);
    const session = await createSession();
    const saved = await runtime.handlers.agent_session_rules_set({
      id: session.id, rules: { files: 'allow', terminal: 'ask' },
    });
    assert(saved.session.approval_rules.files === 'allow' && saved.session.approval_rules.terminal === 'ask',
      'las reglas por canal se guardan en la conversación');
    assert(saved.audit && saved.audit.some((entry) => entry.scope === 'session' && entry.channel === 'files'),
      'la sesión registra la auditoría de sus reglas');
    const registry = require('../electron/agent-provider-registry');
    const ensure = registry.ensureProvider;
    const log = console.error;
    const errors = [];
    try {
      registry.ensureProvider = async () => { throw new Error('dato privado'); };
      console.error = (...args) => errors.push(args.join(' '));
      const offline = await runtime.handlers.agent_sessions_list({});
      assert(offline.sessions.some((item) => item.id === session.id), 'sin proveedor se conservan los chats locales');
      assert(errors.some((msg) => msg.includes('niveles de razonamiento')) && !errors.join('').includes('dato privado'),
        'se informa del fallo de sincronización sin exponer el error privado');
    } finally {
      registry.ensureProvider = ensure;
      console.error = log;
    }
    const listed = await runtime.handlers.agent_sessions_list({});
    assert(listed.sessions.find((item) => item.id === session.id).approval_rules.files === 'allow',
      'la lista pública de conversaciones conserva las reglas');
    const changed = await runtime.handlers.agent_session_permissions_set({ id: session.id, permission_mode: 'full' });
    assert(changed.session.approval_rules.files === 'allow', 'cambiar el modo conserva las reglas');
    for (const rules of [{ terminal: 'allow' }, { other: 'allow' }, { files: 'nope' }, { desconocido: 'ask' }]) {
      let rejected = false;
      try { await runtime.handlers.agent_session_rules_set({ id: session.id, rules }); } catch { rejected = true; }
      assert(rejected, `se rechaza la regla inválida ${JSON.stringify(rules)}`);
    }
    const cleared = await runtime.handlers.agent_session_rules_set({ id: session.id, rules: {} });
    assert(!cleared.session.approval_rules, 'vaciar las reglas vuelve a heredar el modo');
    const policy = await runtime.handlers.agent_policy_rules_set({ rules: { files: 'allow' } });
    assert(policy.rules.files === 'allow' && policy.audit.some((entry) => entry.scope === 'global' && entry.to === 'allow'),
      'las reglas globales se guardan y se auditan');
    const read = await runtime.handlers.agent_policy_get({});
    assert(read.rules.files === 'allow' && read.audit.length >= 1, 'la política global se puede releer');
    await runtime.shutdown();
  }

  {
    const { faux, state } = await open([
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'global-allow.txt', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('hecho'),
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'session-deny.txt', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('bloqueado'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_policy_rules_set({ rules: { files: 'allow' } });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'primero' });
    assert(await waitIdle(session.id), 'el turno con regla global allow termina');
    assert(state.dispatches.length === 1 && state.dispatches[0].approval_source === 'rule',
      'la regla global permite el efecto');
    await runtime.handlers.agent_session_rules_set({ id: session.id, rules: { files: 'deny' } });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'segundo' });
    assert(await waitIdle(session.id), 'el turno con override de sesión termina');
    assert(state.dispatches.length === 1, 'la regla de sesión bloquea aunque la global permita');
    faux.setResponses([]);
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'a.txt', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('hecho'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_session_rules_set({ id: session.id, rules: { files: 'allow' } });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'escribe' });
    assert(await waitIdle(session.id), 'el turno con regla allow termina');

    const [approval] = [...state.approvals.values()];
    assert(approval && approval.status === 'approved' && approval.source === 'rule',
      'la aprobación automática conserva su fuente rule');
    assert(state.dispatches.length === 1 && state.dispatches[0].approval_source === 'rule',
      'el dispatch registra que la acción la permitió una regla');
    state.receiptsError = new Error('No se pudieron consultar los recibos');
    await require('node:assert/strict').rejects(
      runtime.handlers.agent_messages_list({ session_id: session.id }), /consultar los recibos/,
    );
    delete state.receiptsError;
    const listed = await runtime.handlers.agent_messages_list({ session_id: session.id });
    const call = listed.messages.flatMap((message) => message.tool_calls || []).find((item) => item.name === 'fs_write');
    assert(call && call.channel === 'files' && call.approval_source === 'rule',
      'el recibo proyecta canal y fuente');
    assert(call.undo && call.undo.available === true && call.dispatch_id === state.dispatches[0].call_id,
      'el recibo expone el id durable y la posibilidad de deshacer');
    const page = await runtime.handlers.agent_messages_page({ session_id: session.id });
    const target = { session_id: session.id, message_id: page.messages.find(m => m.role === 'user').id };
    const review = await runtime.handlers.agent_edit_preview(target);
    assert(review.effects.length === 1 && review.effects[0].path === 'a.txt' && review.effects[0].undo.available,
      'Editar identifica el archivo creado y su copia de deshacer');
    const { session: edited } = await runtime.handlers.agent_session_fork({ ...target, edit_revision: review.revision });
    assert(!(await runtime.handlers.agent_messages_page({ session_id: edited.id })).messages.length &&
      !edited.approval_rules?.files && !state.undoCalls.length, 'editar el primer pedido empieza antes de él sin aprobar ni deshacer');
    const undone = await runtime.handlers.agent_effect_undo({ session_id: session.id, call_id: call.dispatch_id });
    assert(undone.undone === true && state.undoCalls.length === 1,
      'Undo llega al backend con el id durable de la acción');
    assert(await waitFor(async () => {
      const { messages } = await runtime.handlers.agent_messages_list({ session_id: session.id });
      return messages.some((message) => /deshizo/.test(String(message.content)) && /archivo\.txt/.test(String(message.content)));
    }), 'el Undo avisa al agente de que el archivo ya no conserva lo escrito');
    await require('node:assert/strict').rejects(
      runtime.handlers.agent_session_fork({ ...target, edit_revision: review.revision }), /cambió/,
    );
    const harness = shared.state.harness;
    const original = harness.conversation;
    try {
      harness.conversation = async () => null;
      await require('node:assert/strict').rejects(
        runtime.handlers.agent_effect_undo({ session_id: session.id, call_id: 'otra-accion' }),
        /Se deshizo la acción, pero no se pudo avisar al agente/,
      );
      assert(state.undoCalls.length === 2, 'el fallo al avisar no vuelve a ejecutar Undo');
    } finally {
      harness.conversation = original;
    }
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'b.txt', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('bloqueado'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_session_rules_set({ id: session.id, rules: { files: 'deny' } });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'escribe' });
    assert(await waitIdle(session.id), 'el turno bloqueado por regla termina');

    const listed = await runtime.handlers.agent_messages_list({ session_id: session.id });
    const call = listed.messages.flatMap((message) => message.tool_calls || []).find((item) => item.name === 'fs_write');
    assert(state.dispatches.length === 0 && call && call.status === 'denied'
      && /bloqueó el canal/i.test(String(call.result || '')),
      'una regla deny bloquea sin ejecutar y deja el motivo en el resultado');
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'c.txt', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('hecho'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'escribe' });
    assert(await waitFor(() => [...state.approvals.values()].some((a) => a.status === 'pending')),
      'sin reglas la acción sigue pidiendo aprobación');
    const [approval] = [...state.approvals.values()];
    await runtime.handlers.agent_approve({ approval_id: approval.id });
    assert(await waitIdle(session.id), 'el turno manual termina');
    assert(approval.source === 'manual' && state.dispatches[0].approval_source === 'manual',
      'la aprobación manual se distingue de una regla');
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'quick-rule.txt', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('hecho'),
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'quick-rule-2.txt', content: 'y' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('hecho otra vez'),
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'quick-rule-3.txt', content: 'z' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('omitido'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'primero' });
    assert(await waitFor(() => [...state.approvals.values()].some((a) => a.status === 'pending')),
      'la primera acción sigue pidiendo aprobación');
    const [first] = [...state.approvals.values()];
    await runtime.handlers.agent_approve({ approval_id: first.id, channel: 'files', rule: 'allow' });
    assert(await waitIdle(session.id), 'la aprobación con regla rápida termina');
    const listed = await runtime.handlers.agent_sessions_list({});
    assert(listed.sessions.find((item) => item.id === session.id).approval_rules.files === 'allow',
      'la regla rápida se guarda durante la aprobación pendiente');
    const policy = await runtime.handlers.agent_policy_get({});
    assert(policy.audit.some((entry) => entry.channel === 'files' && entry.to === 'allow'),
      'la regla rápida se audita');
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'segundo' });
    assert(await waitIdle(session.id), 'el segundo turno termina');
    assert(state.dispatches.length === 2 && state.dispatches[1].approval_source === 'rule',
      'la regla rápida permite la siguiente acción del canal');
    assert([...state.approvals.values()].filter((a) => a.status === 'pending').length === 0,
      'la segunda acción no vuelve a pedir aprobación');
    await runtime.handlers.agent_session_rules_set({ id: session.id, rules: { files: 'ask' } });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'tercero' });
    const pendingFile = () => [...state.approvals.values()].find((a) => a.status === 'pending');
    assert(await waitFor(pendingFile), 'volver a preguntar detiene la siguiente escritura');
    assert(state.dispatches.length === 2, 'la tercera escritura espera la decisión');
    const denied = pendingFile().id;
    await runtime.handlers.agent_deny({ approval_id: denied, reason: 'Solo resume' });
    assert(await waitIdle(session.id), 'rechazar la escritura reanuda el turno');
    const history = await runtime.handlers.agent_messages_list({ session_id: session.id });
    assert(history.messages.some(message => message.role === 'tool_result' && message.content.includes('Solo resume')),
      'el agente recibe la alternativa elegida por el usuario');
    await require('node:assert/strict').rejects(runtime.handlers.agent_approve({ approval_id: denied, channel: 'files', rule: 'allow' }));
    const sessions = await runtime.handlers.agent_sessions_list({});
    assert(sessions.sessions.find(item => item.id === session.id).approval_rules.files === 'ask',
      'una segunda respuesta no puede guardar otra regla');
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'out/remember.txt', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('hecho'),
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'out/remember-2.txt', content: 'y' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('hecho otra vez'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'primero' });
    assert(await waitFor(() => [...state.approvals.values()].some((a) => a.status === 'pending')),
      'la primera acción pide aprobación antes de recordar');
    const [first] = [...state.approvals.values()];
    const pending = { ...first, id: 'invalid-scope', params: { path: 'a/file.txt' } };
    state.approvals.set(pending.id, pending);
    await require('node:assert/strict').rejects(
      runtime.handlers.agent_approve({ approval_id: pending.id, remember: true }),
      /alcance|permiso de ruta/,
    );
    assert(pending.status === 'pending', 'un alcance inválido no aprueba ni ejecuta la acción');
    state.approvals.delete(pending.id);
    await runtime.handlers.agent_approve({ approval_id: first.id, remember: true });
    assert(await waitIdle(session.id), 'la aprobación recordada termina');
    const listed = await runtime.handlers.agent_sessions_list({});
    const remembered = listed.sessions.find((item) => item.id === session.id);
    assert(!remembered.approval_rules, 'recordar no degrada al canal completo cuando hay objetivo');
    assert((remembered.scoped_rules || []).some((r) => r.scope === 'path' && r.value === 'out' && r.decision === 'allow'),
      'recordar guarda una regla acotada a la carpeta de la escritura');
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'segundo' });
    assert(await waitIdle(session.id), 'el segundo turno termina sin decisión manual');
    const approvals = [...state.approvals.values()];
    assert(approvals.filter((a) => a.source === 'manual').length === 1
      && approvals.every((a) => a.status === 'approved'),
      'recordar evita una segunda aprobación manual en la misma carpeta');
    assert(state.dispatches.length === 2 && state.dispatches[1].approval_source === 'scoped',
      'la segunda llamada se ejecuta por la regla acotada recordada');
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'remember-deny.txt', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('rechazado'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'escribe' });
    assert(await waitFor(() => [...state.approvals.values()].some((a) => a.status === 'pending')),
      'la acción pide aprobación');
    const [approval] = [...state.approvals.values()];
    await runtime.handlers.agent_deny({ approval_id: approval.id, remember: true });
    assert(await waitIdle(session.id), 'el turno rechazado termina');
    const listed = await runtime.handlers.agent_sessions_list({});
    assert(!listed.sessions.find((item) => item.id === session.id).approval_rules,
      'recordar un rechazo no guarda ninguna regla de permiso');
    await runtime.shutdown();
  }

  {
    const command = (name) => fauxAssistantMessage([fauxToolCall(name, { command: 'Write-Output prueba' })],
      { stopReason: 'toolUse' });
    const { state } = await open([
      command('shell_run'), command('shell_job_start'), fauxAssistantMessage('hecho'),
      command('shell_run'), fauxAssistantMessage('bloqueado'),
      command('shell_run'), fauxAssistantMessage('cancelado'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_tools_set({ session_id: session.id, names: ['shell_run', 'shell_job_start'] });
    const send = () => runtime.handlers.agent_message_send({ session_id: session.id, content: 'ejecuta' });
    await runtime.handlers.agent_session_permissions_set({ id: session.id, permission_mode: 'full' });
    await send();
    assert(await waitIdle(session.id), 'PowerShell y los trabajos de fondo terminan sin interacción');
    assert(state.dispatches.length === 2 && state.dispatches.every((d) => d.approval_source === 'full'),
      'cada ejecución conserva la autorización de Acceso completo');
    shared.securityReviewProvider = async () => ({ verdict: 'block', reason: 'riesgo' });
    try {
      await send();
      assert(await waitIdle(session.id) && state.dispatches.length === 2 &&
        [...state.approvals.values()][2]?.source === 'reviewer', 'el revisor aún puede bloquear PowerShell');
    } finally {
      shared.securityReviewProvider = null;
    }
    await runtime.handlers.agent_session_permissions_set({ id: session.id, permission_mode: 'auto' });
    await send();
    assert(await waitFor(() => state.approvals.size === 4), 'al salir de Acceso completo vuelve la confirmación');
    await runtime.handlers.agent_deny({ approval_id: [...state.approvals.values()][3].id });
    assert(await waitIdle(session.id) && state.dispatches.length === 2, 'el comando rechazado no se ejecuta');
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('shell_run', { command: 'Remove-Item .\\tmp -Recurse' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('fs_read', { path: 'acceso.txt' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('hecho'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_session_permissions_set({ id: session.id, permission_mode: 'full' });
    await runtime.handlers.agent_session_rules_set({ id: session.id, rules: { terminal: 'ask' } });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'ejecuta' });
    assert(await waitIdle(session.id), 'la regla de preguntar del terminal no detiene el chat en Acceso completo');
    const [denied] = state.approvals.values();
    assert(denied?.status === 'denied' && denied.source === 'full' && !state.dispatches.some(d => d.method === 'shell_run'),
      'una regla de preguntar impide ejecutar el comando sin autorización');
    assert(state.dispatches.length === 1 && state.dispatches[0].method === 'fs_read',
      'el mismo turno continúa con la lectura autorizada');
    const { messages } = await runtime.handlers.agent_messages_list({ session_id: session.id });
    assert(messages.at(-1).outcome === 'requiere_accion' && /regla.*confirmación/i.test(messages.at(-1).content),
      'el chat explica el bloqueo aunque el modelo responda hecho');
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'archivo.cmd', content: 'prueba' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Hecho'),
    ]);
    const { id } = await createSession();
    await runtime.handlers.agent_session_permissions_set({ id, permission_mode: 'full' });
    await runtime.handlers.agent_session_rules_set({ id, tool_rules: [{ scope: 'tool', target: 'fs_write', level: 'auto_review' }] });
    await runtime.handlers.agent_message_send({ session_id: id, content: 'Guarda el archivo' });
    assert(await waitIdle(id), 'una revisión inconclusa no detiene Acceso completo');
    const { messages, pending_approvals } = await runtime.handlers.agent_messages_list({ session_id: id });
    assert(!pending_approvals.length && !state.dispatches.length, 'la escritura no se ejecuta ni espera confirmación');
    const answer = messages.at(-1).content;
    assert(/bloqueó la escritura del archivo/.test(answer) && !/pendiente comprobar|Hecho/.test(answer),
      'el chat explica el bloqueo sin pedir comprobar un archivo que no se escribió');
    await runtime.shutdown();
  }

  {
    const routine = { action: 'create', content: 'Revisa pedidos', condition: 'Hay pedidos nuevos', every_minutes: 1 };
    const { state, faux } = await open([
      fauxAssistantMessage([fauxToolCall('task_schedule', routine)], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Programada'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_session_permissions_set({ id: session.id, permission_mode: 'full' });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'Cada minuto revisa si hay pedidos nuevos' });
    assert(await waitIdle(session.id), 'el intervalo corto no deja el chat esperando');
    assert([...state.approvals.values()][0]?.status === 'denied' && !state.dispatches.length,
      'Acceso completo no programa una rutina sin consentimiento');
    await runtime.handlers.agent_session_permissions_set({ id: session.id, permission_mode: 'auto' });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('task_schedule', routine)], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Programada'),
    ]);
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'Programa la revisión ahora' });
    assert(await waitFor(() => state.approvals.size === 2), 'en automático el intervalo corto espera aprobación');
    const approval = [...state.approvals.values()][1];
    assert(approval.status === 'pending' && !state.dispatches.length, 'el agente aún no programó la rutina');
    await runtime.handlers.agent_approve({ approval_id: approval.id });
    assert(await waitIdle(session.id), 'la creación termina al aprobar');
    const [task] = (await runtime.handlers.agent_tasks_list({ session_id: session.id })).tasks;
    assert(task.interval_ms === 60000 && task.condition === 'Hay pedidos nuevos' && task.content.includes('noop'),
      'la condición se comprueba cada minuto y contempla omitir la tarea');
    await runtime.shutdown();
  }

  {
    const due = new Date(Date.now() + 60000).toISOString();
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('task_schedule', { action: 'create', content: 'Revisa el estado', due_at: due })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('programado'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'programa la revisión' });
    assert(await waitFor(() => [...state.approvals.values()].some((a) => a.method === 'task_schedule' && a.status === 'pending')),
      'task_schedule create pide aprobación');
    const [approval] = [...state.approvals.values()];
    assert(approval.channel === 'agenda', 'la aprobación pertenece al canal agenda');
    assert(state.dispatches.length === 0, 'el encargo no se crea antes de decidir');
    await runtime.handlers.agent_approve({ approval_id: approval.id });
    assert(await waitIdle(session.id), 'el turno programado termina');
    assert(state.dispatches.length === 1, 'el encargo se despacha una vez');
    const [dispatch] = state.dispatches;
    assert(dispatch.method === 'task_schedule' && dispatch.channel === 'agenda'
      && dispatch.approval_source === 'manual', 'el recibo registra canal agenda y aprobación manual');
    assert(dispatch.status === 'succeeded' && JSON.parse(dispatch.result).scheduled.content === 'Revisa el estado',
      'schedule se ejecutó y el op_id quedó cerrado');
    const listed = await runtime.handlers.agent_messages_list({ session_id: session.id });
    const call = listed.messages.flatMap((message) => message.tool_calls || []).find((item) => item.name === 'task_schedule');
    assert(call && call.status === 'done' && call.channel === 'agenda' && call.approval_source === 'manual',
      'la proyección muestra el recibo del encargo');
    const recovered = {
      id: 'ap-recovered', session_id: session.id, call_id: 'recovered@task:recovered-task',
      method: 'task_schedule', params: { action: 'create', content: 'Reintento', due_at: due },
      status: 'approved', source: 'manual', channel: 'agenda',
    };
    state.approvals.set(recovered.id, recovered);
    const recoveredResult = JSON.parse(await toolDispatch.dispatchApproved(recovered, ctx()));
    assert(recoveredResult.scheduled && recoveredResult.scheduled.content === 'Reintento',
      'una aprobación recuperada de agenda ejecuta el encargo');
    const recoveredDispatch = state.dispatches.find((item) => item.call_id === recovered.call_id);
    assert(recoveredDispatch && recoveredDispatch.channel === 'agenda'
      && recoveredDispatch.approval_source === 'manual', 'la aprobación recuperada conserva su recibo');
    await runtime.shutdown();
  }

  {
    const { state } = await open([
      fauxAssistantMessage([fauxToolCall('task_schedule', { action: 'list' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('sin encargos'),
    ]);
    const session = await createSession();
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'lista mis encargos' });
    assert(await waitIdle(session.id), 'listar encargos no espera aprobación');
    assert(state.approvals.size === 0 && state.dispatches.length === 0,
      'action list no crea aprobación ni recibo');
    const listed = await runtime.handlers.agent_messages_list({ session_id: session.id });
    const call = listed.messages.flatMap((message) => message.tool_calls || []).find((item) => item.name === 'task_schedule');
    assert(call && call.status === 'done' && JSON.parse(call.result).tasks.length === 0,
      'action list ejecuta la lectura directa');
    await runtime.shutdown();
  }

  finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
