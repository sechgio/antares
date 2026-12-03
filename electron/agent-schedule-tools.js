'use strict';

const crypto = require('node:crypto');
const { shared, ctx, conversation, requireSession, validation, bridge } = require('./agent-shared');
const {
  isActiveTask,
  pruneTasks,
  transition,
  resolveTimezone,
  scheduledResult,
  quoted,
  MAX_MESSAGE_CHARS,
  MAX_QUESTION_CHARS,
  TASK_REPORT_PROMPT,
} = require('./agent-task-utils');
const { isRecurring, nextOccurrence, normalizeCalendar, windowDelay } = require('./agent-schedule');
const queue = require('./agent-queue');
const { listTasks, hasDeletedProfile, tick } = require('./agent-schedule-runner');
const { DEFAULT_MAX_ROUTINES, DEFAULT_ROUTINE_MIN_MINUTES } = require('./agent-profiles');

const TOOL = {
  name: 'task_schedule',
  kind: 'meta',
  module: 'agenda',
  gated: true,
  replay_safe: true,
  description:
    'Encargos del usuario. Antares abierto o en bandeja; recupera pendientes. ' +
    'list lee; cambios con aprobación y sin permisos nuevos. ' +
    'create: content y uno de trigger, due_at ISO 8601 con zona (every_minutes repite), ' +
    'at_local_time HH:MM (days_of_week 0-6, diario por defecto) o cron de 5 campos. ' +
    'Calendario: timezone IANA, sin due_at/every_minutes. window_minutes limita el retraso. ' +
    'sheet_row_added: spreadsheet_id, range, key_column absoluta. ' +
    'enqueue FIFO; pause/resume cola; cancel por id. agent: id/nombre único, con sus permisos. ' +
    'apps: notepad, calc, mspaint, explorer, cmd, powershell, control o taskmgr (máx. 8 apps/25 efectos). ' +
    'Ignora concesiones. Sin apps pide aprobación. Nunca encoles por iniciativa propia.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'list', 'cancel', 'enqueue', 'pause', 'resume'] },
      content: { type: 'string', minLength: 1, maxLength: 12000 },
      due_at: { type: 'string' },
      every_minutes: { type: 'integer', minimum: 1, maximum: 525600 },
      at_local_time: { type: 'string' },
      days_of_week: { type: 'array', items: { type: 'integer' } },
      cron: { type: 'string' },
      timezone: { type: 'string' },
      window_minutes: { type: 'integer', minimum: 0, maximum: 120 },
      apps: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 40 }, maxItems: 8 },
      id: { type: 'string' },
      trigger: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['file_changed', 'task_completed', 'task_result_new', 'task_result_verified'] },
          path: { type: 'string', maxLength: 500 },
          pattern: { type: 'string', maxLength: 200 },
          task_id: { type: 'string', maxLength: 100 },
        },
        required: ['type'],
        additionalProperties: false,
      },
      spreadsheet_id: { type: 'string', maxLength: 200 },
      range: { type: 'string', maxLength: 500 },
      key_column: { type: 'string', maxLength: 3 },
      agent: { type: 'string', maxLength: 120 },
    },
    required: ['action'],
  },
};

async function schedule(args, sessionId, api) {
  const session = await requireSession(sessionId);
  const state = shared.state;
  if (args.action === 'enqueue') {
    const target = args.agent !== undefined ? await require('./agent-profiles').resolveTargetSession(args.agent) : null;
    return queue.enqueue(args.content, target ? target.id : sessionId, api?.taskId, session);
  }
  if (args.action === 'pause') return queue.setQueuePaused(sessionId, true);
  if (args.action === 'resume') return queue.setQueuePaused(sessionId, false);
  if (args.action === 'list') return listTasks({ session_id: sessionId });
  if (args.action === 'cancel') {
    return state.harness.commit(async (tx) => {
      const doc = await tx.doc(state.TasksDoc);
      const task = doc.tasks[args.id];
      if (!task || task.session_id !== sessionId) throw validation('El encargo programado no existe');
      if (task.status === 'delivering')
        throw validation('El encargo ya se está entregando; detén el turno para interrumpirlo');
      transition(task, 'cancelled', 'Cancelado por el agente');
      return { cancelled: true, id: task.id };
    }, ctx());
  }
  if (args.action !== 'create' && args.action !== 'update')
    throw validation('Indica el encargo y una fecha ISO 8601 con zona horaria');
  const content = typeof args.content === 'string' ? args.content.trim() : '';
  let dueAt =
    typeof args.due_at === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(args.due_at) ? Date.parse(args.due_at) : NaN;
  const hasInterval = Object.prototype.hasOwnProperty.call(args, 'every_minutes');
  const interval = args.every_minutes == null ? null : args.every_minutes;
  const windowMinutes = args.window_minutes;
  let calendar;
  try {
    calendar = normalizeCalendar(args);
  } catch (err) {
    throw validation(err.message);
  }
  if (calendar && (args.due_at !== undefined || hasInterval || args.trigger !== undefined)) {
    throw validation(
      'Para una rutina de calendario, usa «at_local_time: 07:30» o «cron: 30 7 * * 1-5» sin due_at, every_minutes ni trigger.',
    );
  }
  if (
    windowMinutes !== undefined &&
    ((!calendar && !interval) || !Number.isInteger(windowMinutes) || windowMinutes < 0 || windowMinutes > 120)
  ) {
    throw validation('Usa window_minutes entre 0 y 120 en una rutina, por ejemplo 15.');
  }
  if (args.action === 'update' && (calendar || windowMinutes !== undefined)) {
    throw validation('Para cambiar el calendario o la ventana, cancela la rutina y crea otra.');
  }
  const { validateTrigger, EXTERNAL_TYPES } = require('./agent-triggers');
  let trigger = null;
  const { spreadsheet_id, range, key_column } = args;
  const sheetArgs = spreadsheet_id !== undefined || range !== undefined || key_column !== undefined;
  if (sheetArgs && args.trigger !== undefined) throw validation('Indica un solo trigger');
  if (sheetArgs || args.trigger !== undefined) {
    try {
      trigger = validateTrigger(
        sheetArgs ? { type: 'sheet_row_added', spreadsheet_id, range, key_column } : args.trigger,
      );
    } catch (err) {
      throw validation(String((err && err.message) || err));
    }
    if (args.due_at !== undefined || hasInterval)
      throw validation('Un encargo por evento no admite fecha ni repetición: se activa cuando ocurre el evento');
  }
  const editingWithoutDate = args.action === 'update' && args.due_at === undefined && !hasInterval;
  const invalidSchedule = 'Indica el encargo y una fecha ISO 8601 con zona horaria; la repetición mínima es un minuto';
  if (
    !content ||
    content.length > 12000 ||
    (!trigger && !calendar && !editingWithoutDate && !Number.isFinite(dueAt)) ||
    (hasInterval && interval !== null && (!Number.isInteger(interval) || interval < 1 || interval > 525600))
  ) {
    throw validation(invalidSchedule);
  }
  let apps = null;
  if (args.apps !== undefined) {
    if (
      !Array.isArray(args.apps) ||
      args.apps.length > 8 ||
      !args.apps.every((app) => typeof app === 'string' && app.trim().length >= 1 && app.trim().length <= 40)
    ) {
      throw validation('La lista de apps debe ser alias válidos de aplicaciones (máximo 8)');
    }
    apps = [...new Set(args.apps.map((app) => app.trim().toLowerCase()))];
  }
  if (!trigger && dueAt <= Date.now()) throw validation('La fecha del encargo debe estar en el futuro');
  const timezone = resolveTimezone(args.timezone);
  const silent = args.silent === true;
  const id =
    args.action === 'update'
      ? String(args.id || '')
      : crypto.createHash('sha256').update(`${sessionId}:${api?.taskId}`).digest('hex').slice(0, 24);
  // Un encargo dirigido (agent) conserva session_id de quien lo crea — lo lista,
  // edita y cancela — pero se entrega a la conversación destino: el ejecutor es
  // target_session_id || session_id en el disparo, la entrega y las respuestas.
  const target = args.agent !== undefined ? await require('./agent-profiles').resolveTargetSession(args.agent) : null;
  const executor = target || session;
  const externalTriggers = require('./agent-external-triggers');
  const external = await externalTriggers.prepareTrigger(
    trigger,
    api?.byUser && args.action === 'create' && !executor.incognito,
  );
  const profileId = executor.profile && !executor.profile.portable ? executor.profile.id : null;
  return state.harness
    .commit(async (tx) => {
      const doc = await tx.doc(state.TasksDoc);
      let profile;
      let minMinutes = DEFAULT_ROUTINE_MIN_MINUTES;
      if (interval || trigger || calendar) {
        const { profiles } = await tx.doc(state.ProfilesDoc);
        profile = profileId ? profiles[profileId] : null;
        minMinutes = profile?.routine_min_minutes ?? DEFAULT_ROUTINE_MIN_MINUTES;
        if (profileId && interval && !api?.byUser && interval < minMinutes) {
          throw validation(`Un agente no puede programarse rutinas cada menos de ${minMinutes} minutos`);
        }
        if (hasDeletedProfile(session, profiles) || hasDeletedProfile(target, profiles)) {
          throw validation('El agente de esta conversación ya no existe');
        }
      }
      const calendarMin = calendar?.cron && profileId && !api?.byUser ? minMinutes : 0;
      let scheduledDueAt = dueAt;
      if (calendar) {
        try {
          scheduledDueAt = nextOccurrence(
            { id, calendar, timezone, window_minutes: windowMinutes, calendar_min_minutes: calendarMin },
            null,
            Date.now(),
          );
        } catch (err) {
          throw validation(err.message);
        }
      } else {
        scheduledDueAt += windowDelay(id, windowMinutes);
      }
      const checkRoutines = async (exceptId) => {
        if (!profileId || (!interval && !calendar && !external && !api?.fieldReport)) return;
        const { sessions: byId } = await tx.doc(state.SessionsDoc);
        const active = Object.values(doc.tasks).filter(
          (task) =>
            task.id !== exceptId &&
            task.kind !== 'queue' &&
            isActiveTask(task) &&
            (isRecurring(task) || EXTERNAL_TYPES.has(task.trigger?.type) || task.field_report) &&
            byId[task.target_session_id || task.session_id]?.profile?.id === profileId,
        );
        const maxRoutines = profile?.max_routines ?? DEFAULT_MAX_ROUTINES;
        if (active.length >= maxRoutines) {
          throw validation(
            `Este agente ya tiene ${maxRoutines} ${maxRoutines === 1 ? 'rutina' : 'rutinas'}; cancela alguna antes de crear otra`,
          );
        }
      };
      if (args.action === 'update') {
        const task = doc.tasks[id];
        if (!task || task.session_id !== sessionId) throw validation('El encargo programado no existe');
        if (task.status !== 'pending') throw validation('Solo puedes editar encargos pendientes');
        if (task.field_report) throw validation('Desactiva la rutina y completa un ensayo para cambiar su configuración.');
        if (
          task.calendar &&
          (!editingWithoutDate || args.timezone !== undefined || args.trigger !== undefined || args.agent !== undefined)
        )
          throw validation('El horario de la rutina se conserva al editar el encargo.');
        if (!task.calendar && !trigger && !Number.isFinite(scheduledDueAt)) throw validation(invalidSchedule);
        if (hasInterval) await checkRoutines(task.id);
        if (task.trial_id && task.content !== content) delete task.trial_id;
        task.content = content;
        if (!task.trigger && !task.calendar) task.due_at = scheduledDueAt;
        if (hasInterval) task.interval_ms = (interval || 0) * 60000;
        if (!isRecurring(task)) delete task.window_minutes;
        task.silent = silent;
        if (!task.calendar) task.timezone = timezone;
        if (args.agent !== undefined) task.target_session_id = target.id;
        if (args.apps !== undefined) task.apps = apps;
        task.updated_at = Date.now();
        delete task.retry_at;
        delete task.last_error;
        return scheduledResult(task);
      }
      if (doc.tasks[id]) return scheduledResult(doc.tasks[id]);
      if (api?.fieldReport && Object.values(doc.tasks).some(
        (task) => task.kind !== 'queue' && task.session_id === sessionId && task.field_report && isActiveTask(task),
      )) throw validation('Ya hay una revisión de informes activa en esta conversación.');
      if (Object.values(doc.tasks).filter(isActiveTask).length >= 100)
        throw validation('Ya hay 100 encargos pendientes');
      await checkRoutines(null);
      pruneTasks(doc);
      if (external) externalTriggers.registerTrigger(doc, trigger, id, external);
      const now = Date.now();
      const task = {
        id,
        session_id: sessionId,
        content,
        due_at: trigger ? null : scheduledDueAt,
        ...(trigger ? { trigger } : {}),
        interval_ms: (interval || 0) * 60000,
        ...(calendar ? { calendar, ...(calendarMin ? { calendar_min_minutes: calendarMin } : {}) } : {}),
        ...(windowMinutes !== undefined ? { window_minutes: windowMinutes } : {}),
        status: 'pending',
        created_at: now,
        updated_at: now,
        timezone,
        silent,
        runs: [],
        ...(apps ? { apps } : {}),
        ...(target ? { target_session_id: target.id } : {}),
        ...(api?.byUser && args.trial_id ? { trial_id: args.trial_id } : {}),
        ...(api?.fieldReport ? { field_report: api.fieldReport } : {}),
      };
      doc.tasks[id] = task;
      return { scheduled: task };
    }, ctx())
    .then(async (result) => {
      const watching = require('./agent-file-watcher')
        .syncWatchers()
        .catch(() => {});
      if (api?.fieldReport) await watching;
      if (external) externalTriggers.poll();
      if (trigger?.type === 'sheet_row_added')
        require('./agent-sheet-watcher')
          .syncWatchers()
          ?.catch(() => {});
      return result;
    });
}

async function procedureFor(session, id, version) {
  const profile = await require('./agent-execution').sessionProfile(session);
  if (session.incognito || profile?.memory_scope === 'none') throw validation('Esta conversación no usa memoria');
  const { item } = await bridge('agent_memory_explain', { id });
  if (
    item.kind !== 'procedure' ||
    item.status !== 'active' ||
    item.version !== version ||
    (item.profile_id ? item.profile_id !== session.profile?.id : profile?.memory_scope === 'own')
  ) {
    throw validation('El procedimiento cambió o no está disponible para este agente');
  }
  const steps = item.steps.map(
    (step, index) => `${index + 1}. ${quoted(step.tool, 120)}: ${quoted(step.purpose, 500)}`,
  );
  return {
    receipt: { id: item.id, version: item.version, title: item.title },
    text: [
      `Procedimiento «${quoted(item.title, 120)}» (v${item.version}).`,
      `Cuándo: ${quoted(item.when, 500)}`,
      ...steps,
    ].join('\n'),
  };
}

async function saveTask(params = {}) {
  const sessionId = String(params.session_id || '');
  const session = await requireSession(sessionId);
  if (params.kind === 'queue') {
    if (params.id) throw validation('Un encargo en cola no se puede editar; cancélalo y crea otro');
    if (params.trial_id) throw validation('Usa una prueba verificada al programar una rutina');
    if (params.procedure_id) {
      if (params.agent !== undefined) throw validation('Prueba el procedimiento en su conversación');
      const sample = typeof params.content === 'string' ? params.content.trim() : '';
      if (!sample) throw validation('Indica un caso concreto para la prueba');
      const procedure = await procedureFor(session, params.procedure_id, params.procedure_version);
      return queue.enqueue(
        `${procedure.text}\nCaso de prueba: ${sample}`,
        sessionId,
        crypto.randomUUID(),
        session,
        procedure.receipt,
      );
    }
    const target =
      params.agent !== undefined ? await require('./agent-profiles').resolveTargetSession(params.agent) : null;
    return queue.enqueue(params.content, target ? target.id : sessionId, crypto.randomUUID(), session);
  }
  if (params.kind !== undefined && params.kind !== 'schedule') throw validation('Tipo de encargo no válido');
  if (params.procedure_id || params.procedure_version) throw validation('Primero añade la prueba a la cola');
  let fieldReport;
  if (params.trial_id) {
    const { harness, TasksDoc } = shared.state;
    const trial = (await harness.snapshot(TasksDoc, ctx()))?.tasks?.[params.trial_id];
    if (
      params.id ||
      params.agent !== undefined ||
      trial?.session_id !== sessionId ||
      !require('./agent-field-reports').verifiedTrial(trial)
    ) {
      throw validation('Verifica la prueba del procedimiento en esta conversación antes de programarlo');
    }
    if (trial.procedure_trial.field_report) {
      const template = require('../shared/agent-field-report.json');
      fieldReport = await require('./agent-field-reports').activate(session, trial);
      params = {
        session_id: sessionId, trial_id: trial.id, content: template.title,
        trigger: { ...template.trigger, path: fieldReport.folder },
      };
    } else {
      const procedure = await procedureFor(session, trial.procedure_trial.id, trial.procedure_trial.version);
      params = { ...params, content: `${procedure.text}\nEncargo: ${params.content}` };
    }
  }
  const id = typeof params.id === 'string' && params.id ? params.id.slice(0, 64) : undefined;
  return schedule({ ...params, id, action: id ? 'update' : 'create' }, sessionId, {
    taskId: crypto.randomUUID(),
    byUser: true,
    fieldReport,
  });
}

async function cancelTask(params = {}) {
  const state = shared.state;
  const id = String(params.id || '');
  if (!id) throw validation('Indica el encargo que quieres cancelar');
  return state.harness
    .commit(async (tx) => {
      const doc = await tx.doc(state.TasksDoc);
      const task = doc.tasks[id];
      if (!task) throw validation('El encargo programado no existe');
      if (task.procedure_trial && task.status === 'delivering')
        throw validation('Usa Detener para interrumpir la prueba');
      if (task.status !== 'cancelled') transition(task, 'cancelled', 'Cancelado por el usuario');
      return { cancelled: true, id };
    }, ctx())
    .then((result) => {
      require('./agent-file-watcher')
        .syncWatchers()
        .catch(() => {});
      return result;
    });
}

async function runTaskNow(params = {}) {
  const state = shared.state;
  const id = String(params.id || '');
  if (!id) throw validation('Indica el encargo que quieres ejecutar');
  const result = await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const task = doc.tasks[id];
    if (!task) throw validation('El encargo programado no existe');
    if (task.kind === 'queue') throw validation('Un encargo en cola se ejecuta en orden; no se puede adelantar');
    if (task.status === 'cancelled') throw validation('El encargo está cancelado');
    if (task.status === 'delivered') throw validation('El encargo ya se entregó');
    if (task.status === 'delivering')
      throw validation('El encargo ya se está entregando; espera a que termine o cancélalo');
    transition(task, 'pending', 'Ejecutar ahora');
    task.due_at = Date.now();
    delete task.late_due_at;
    task.retry_at = 0;
    delete task.claim_id;
    delete task.claimed_at;
    delete task.current_request_id;
    delete task.continuation_rounds;
    delete task.question;
    return scheduledResult(task);
  }, ctx());
  void tick().catch((err) => console.warn('[agent] scheduled run failed:', err?.message));
  return result;
}

async function respondToTask(params = {}) {
  const state = shared.state;
  const id = String(params.id || '');
  const response = typeof params.response === 'string' ? params.response.trim() : '';
  if (!id || !response) throw validation('Indica el encargo y tu respuesta');
  if (response.length > MAX_MESSAGE_CHARS) throw validation('La respuesta supera el máximo permitido');
  const snapshot = await state.harness.snapshot(state.TasksDoc, ctx());
  const task = snapshot?.tasks?.[id];
  if (!task) throw validation('El encargo programado no existe');
  if (task.status !== 'needs_input') throw validation('El encargo no está esperando una respuesta');
  const session = await requireSession(task.target_session_id || task.session_id);
  const reply = (Number(task.reply_count) || 0) + 1;
  const baseRequestId = task.kind === 'queue' ? `queue:${task.id}` : `schedule:${task.id}:${task.due_at}`;
  const requestId = `${baseRequestId}:reply${reply}`;
  const claimed = await state.harness.commit(async (tx) => {
    const current = (await tx.doc(state.TasksDoc)).tasks[id];
    if (!current || current.status !== 'needs_input') return false;
    transition(current, 'delivering', 'El usuario respondió a tu pregunta');
    current.current_request_id = requestId;
    current.reply_count = reply;
    return true;
  }, ctx());
  if (!claimed) throw validation('El encargo no está esperando una respuesta');
  try {
    const conv = await conversation(session.id);
    if (!task.silent) {
      await conv.submit(
        {
          type: 'write',
          requestId: `${requestId}:notice`,
          entry: { kind: shared.NOTICE_KIND, data: { text: `Respuesta al encargo: ${task.content.slice(0, 120)}` } },
        },
        ctx(),
      );
    }
    await conv.submit(
      {
        type: 'input',
        content:
          `${shared.CONTEXT_MARKER}\nRespuesta del usuario a tu pregunta sobre el encargo «${quoted(task.content, 200)}».\n` +
          `Tu pregunta: ${String(task.question || '').slice(0, MAX_QUESTION_CHARS)}\n` +
          `Respuesta: ${response}\n` +
          'No es un encargo nuevo: continúa el encargo anterior con este dato.\n' +
          TASK_REPORT_PROMPT,
        requestId,
        whenBusy: 'followUp',
      },
      ctx(),
    );
  } catch (err) {
    const message = require('./agent-execution')
      .sanitizeProviderError(String((err && err.message) || err))
      .slice(0, 300);
    await state.harness.commit(async (tx) => {
      const current = (await tx.doc(state.TasksDoc)).tasks[id];
      if (!current || current.status !== 'delivering' || current.current_request_id !== requestId) return;
      transition(current, 'needs_input', message);
      delete current.current_request_id;
      current.last_error = message;
    }, ctx());
    throw err;
  }
  return { answered: true, id };
}

async function verifyTask(params = {}) {
  const state = shared.state;
  const id = String(params.id || '');
  if (!id) throw validation('Indica el encargo que quieres verificar');
  return state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const task = doc.tasks[id];
    if (!task) throw validation('El encargo programado no existe');
    const latest = task.runs?.at(-1);
    if (!params.run_id && task.status === 'delivered') return { verified: true, id };
    const run = params.run_id ? task.runs?.find((entry) => entry.id === params.run_id) : latest;
    const confirmingNoopTrial = run?.noop && task.procedure_trial && params.run_id === latest?.id && task.status === 'delivered';
    if (
      (!params.run_id && task.status !== 'to_verify') ||
      (params.run_id && !run) ||
      (run && (run.status !== 'delivered' || (run.noop && !confirmingNoopTrial)))
    ) throw validation('La corrida no está pendiente de verificación');
    if (run && !run.verified_at) {
      run.id ||= crypto.randomUUID();
      run.verified_at = Date.now();
      if (!run.noop && !task.procedure_trial) require('./agent-events-fire').pendTaskEvent(doc, task, run, 'task_result_verified');
    }
    if (task.status === 'to_verify' && (!params.run_id || params.run_id === latest?.id))
      transition(task, 'delivered', 'Verificado por el usuario');
    return { verified: true, id };
  }, ctx());
}

module.exports = {
  TOOL,
  schedule,
  saveTask,
  cancelTask,
  runTaskNow,
  respondToTask,
  verifyTask,
};
