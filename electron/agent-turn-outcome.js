'use strict';

const path = require('node:path');
const skillResult = require('./agent-skill-result');
const { sameValues } = require('./cloud-connector-common');
const { pendingOutput, countsAsObservation, tracksGenericEffect } = require('./agent-output-evidence');
const { shared } = require('./agent-shared');
const { callSignature, MAX_TOOL_STEPS, messageText } = require('./agent-turn-state');
const { computerCheck, unconfirmedResult } = require('./agent-computer-evidence');
const { isReadOnlyTool } = require('./agent-script');
const { sanitizeProviderError } = require('./agent-provider-registry');

const CHECK = 'Falta comprobar el resultado en el destino solicitado.';
const BARE_SUCCESS =
  /^[¡!]*\s*(?:todo listo|list[oa]|hecho|completado|éxito|done|all done|success|completed)[.!¡\s]*$/i;
const RANGES = new Map([
  ['excel_update_range', 'excel_read_range'],
  ['gsheets_update_range', 'gsheets_read'],
]);

function rangeKey(name, args) {
  return JSON.stringify([RANGES.get(name) || name, args.item_id ?? args.spreadsheet_id, args.worksheet, args.range]);
}

function checkRange(turn, name, args, result) {
  const key = rangeKey(name, args);
  if (RANGES.has(name)) {
    turn.ranges ??= new Map();
    const address = result?.address ?? result?.updated_range;
    turn.ranges.set(key, { address, values: args.values, reader: RANGES.get(name) });
    return;
  }
  const check = turn.ranges?.get(key);
  if (!check) return;
  check.attempted = true;
  const expected = check.values;
  const address = result?.address ?? result?.range;
  if (check.address && address !== check.address) return;
  if (
    !Array.isArray(expected) ||
    !expected.length ||
    !expected.every(Array.isArray) ||
    !Array.isArray(result?.values) ||
    !result.values.every(Array.isArray) ||
    (result.item_id && result.item_id !== args.item_id) ||
    (result.spreadsheet_id && result.spreadsheet_id !== args.spreadsheet_id) ||
    !sameValues(result.values, expected)
  )
    return;
  turn.ranges.delete(key);
  turn.observed = true;
  turn.rangeVerified = true;
}

function observeDirectory(turn, result) {
  const folder = result?.path ?? result?.workspace;
  if (!Array.isArray(result?.entries) || typeof folder !== 'string' || !path.isAbsolute(folder)) return;
  const files = new Map(result.entries.filter((item) => item?.type === 'file').map((item) => [item.name, item.size]));
  turn.listings ??= new Map();
  turn.listings.set(folder, files);
  for (const [root, change] of turn.directories || []) {
    if (!change.before) continue;
    const relative = path.relative(root, folder);
    if (!relative) change.removed = [...change.before].filter(([name]) => !files.has(name));
    else if (!path.isAbsolute(relative) && !relative.split(path.sep).includes('..')) {
      for (const [name, size] of files) change.destinations.set(name, size);
    }
    if (
      change.removed?.length &&
      change.removed.every(([name, size]) => Number.isSafeInteger(size) && change.destinations.get(name) === size)
    ) {
      turn.directories.delete(root);
      turn.moved = (turn.moved || 0) + change.removed.length;
    }
  }
}

function observeCommand(turn, args, result) {
  if (Number.isInteger(result?.exit_code) && result.exit_code !== 0) {
    turn.executionFailed = true;
    return;
  }
  if (result?.exit_code !== 0 || !/\b(?:Move-Item|move|mv)\b/i.test(args.command)) {
    turn.uncertain = true;
    return;
  }
  turn.directories ??= new Map();
  const root = result?.cwd;
  turn.directories.set(root, { before: turn.listings?.get(root), destinations: new Map() });
}

function observeOutputFile(turn, spec, args, result) {
  const { name } = spec;
  if (tracksGenericEffect(spec, turn, args) && !/^(web_|cua_|desktop_)/.test(name) && spec.kind !== 'meta') {
    const target = result?.saved_path || result?.output_path;
    if (typeof target !== 'string' || !path.isAbsolute(target)) turn.uncertain = true;
    else (turn.outputPaths ??= new Set()).add(path.normalize(target));
  }
  const source = result?.source?.path || result?.path;
  if (['fs_read', 'file_read'].includes(name) && typeof source === 'string' && result.content != null)
    turn.outputPaths?.delete(path.normalize(source));
}

function observeMessageDelivery(turn, name, args, result, failed) {
  if (name === 'mail_draft' && !failed && result?.mail_draft?.draft_id)
    (turn.unsent ??= new Set()).add(result.mail_draft.draft_id);
  if (name === 'mail_send' || name === 'slack_post') {
    const key = callSignature(name, args);
    if (failed || result?.uncertain) (turn.unconfirmedSends ??= new Set()).add(key);
    else turn.unconfirmedSends?.delete(key);
  }
  if (name === 'mail_send' && (result?.submitted || result?.uncertain))
    turn.unsent?.delete(result.draft_id ?? args.draft_id);
}

function observeSuccessfulAction(turn, name, args, result) {
  if (name === 'skills_read') skillResult.observeSkill(turn, result);
  if (name === 'work_item' && result?.item?.done_means && ['add', 'set', 'done'].includes(args.action))
    turn.doneMeans = result.item.done_means;
  if (name === 'skill_create' && result?.updated) {
    turn.skillFormats?.delete(result.id);
    turn.skillCriteria?.delete(result.id);
  }
  if (name === 'connection_request' && result?.connection_request) turn.connectionRequested = true;
  if (name === 'profile_propose' && result?.profile_proposal) turn.pendingProposal = true;
  if (name === 'task_report') turn.report = result?.kind;
}

function hasIncompletePages(result) {
  if (result?.kind !== 'pdf') return false;
  const pages = result.content;
  return (
    !Array.isArray(pages) ||
    pages.length !== result.pages ||
    !pages.some((page) => typeof page?.text === 'string' && page.text.trim())
  );
}

function observeDocument(turn, files) {
  if (Array.isArray(files) && files.length && files.every((file) => file?.sha256 && file.pages > 0))
    turn.observed = true;
  else turn.uncertain = true;
}

function observeEvidence(turn, spec, args, result) {
  const { name } = spec;
  if (RANGES.has(name) || name === 'excel_read_range' || name === 'gsheets_read') {
    checkRange(turn, name, args, result);
    if (RANGES.has(name)) return;
  }
  if (name === 'shell_run') return observeCommand(turn, args, result);
  if (name === 'fs_list') observeDirectory(turn, result);
  if (hasIncompletePages(result)) {
    turn.uncertain = true;
    return;
  }
  switch (name) {
    case 'script_run':
      if (result?.incomplete_calls || result?.saved_error) turn.uncertain = true;
      return;
    case 'mail_draft':
      if (result?.mail_draft?.sha256) turn.observed = true;
      return;
    case 'document_generate':
      return observeDocument(turn, result?.artifact?.files);
    default:
      observeOutputFile(turn, spec, args, result);
      if (countsAsObservation(spec) || (spec.kind === 'native' && isReadOnlyTool(spec))) turn.observed = true;
  }
}

function observeTool(turn, spec, args, result, failed) {
  const { name } = spec;
  turn.usedTools = true;
  if (!failed) observeSuccessfulAction(turn, name, args, result);
  require('./agent-source-status').observeSource(turn, name, args, result, failed);
  observeMessageDelivery(turn, name, args, result, failed);
  if (
    result?.uncertain ||
    result?.submitted ||
    result?.queued ||
    (name === 'mail_draft' && !result?.mail_draft?.sha256)
  )
    turn.uncertain = true;
  if (failed) {
    const check = turn.ranges?.get(rangeKey(name, args));
    if (check) check.attempted = true;
    return;
  }
  if (unconfirmedResult(result) || result?.truncated || result?.result_truncated) {
    turn.uncertain = true;
    return;
  }
  observeEvidence(turn, spec, args, result);
}

function cancellationOutcome(live, turn) {
  if (live.tools?.length || (live.run && hasTools(turn)))
    return action('Comprueba el estado de las acciones interrumpidas antes de repetirlas.');
  return {};
}

function hasTools(turn) {
  return turn && (turn.usedTools || turn.toolCallIds?.size || turn.log?.tool_calls.length);
}

function action(summary) {
  return { outcome: 'requiere_accion', summary };
}

function outputCheck(answer, turn, api) {
  if (!['stop', 'length'].includes(answer.stopReason) || answer.errorMessage) return {};
  const { unchecked, blocked, sheets } = pendingOutput(turn);
  const targets = [...unchecked, ...(turn.permissionBlocks?.size ? [] : blocked), ...sheets]
    .slice(0, 4)
    .map(shared.neutralizePlanText);
  if (!targets.length) {
    const exhausted = (shared.rounds.get(api.conversationId) || 0) >= MAX_TOOL_STEPS;
    const text = messageText(answer.content);
    const pending =
      artifactCheck(turn, exhausted, shared.CHECK_MARKER) ?? computerCheck(turn, exhausted, shared.CHECK_MARKER, text);
    if (pending.check || pending.message) return pending;
    return skillResult.checkSkill(turn, text, exhausted, shared.CHECK_MARKER);
  }
  const pending = `Queda pendiente comprobar el resultado de ${targets.join(', ')}.`;
  if (
    !(unchecked.length || sheets.length) ||
    turn.outputCheckSent ||
    (shared.rounds.get(api.conversationId) || 0) >= MAX_TOOL_STEPS
  )
    return { message: pending };
  turn.outputCheckSent = true;
  const advice = [
    unchecked.length
      ? 'Comprueba el contenido del archivo exacto con fs_read y verify_content=true. Observa el resultado antes de reintentar la escritura.'
      : '',
    sheets.length
      ? 'Comprueba las hojas y columnas exactas indicadas. Si una fuente sigue incompleta, indica cuál y su error.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { check: { continue: `${shared.CHECK_MARKER} ${pending} ${advice}` } };
}

function artifactCheck(turn, exhausted, marker) {
  const ranges = [...(turn.ranges?.values() || [])];
  const readers = [...new Set(ranges.filter((check) => !check.attempted).map((check) => check.reader))];
  const listing = [...(turn.directories?.values() || [])].some((check) => check.before);
  const advice = [
    readers.length && 'Relee cada rango modificado con ' + readers.join(' o ') + ' y compara los valores.',
    listing && 'Usa fs_list en origen y destino para contrastar los archivos movidos.',
    turn.outputPaths?.size && 'Abre con fs_read o file_read el archivo generado y comprueba el contenido.',
  ].filter(Boolean);
  if (advice.length && !turn.artifactCheckSent && !exhausted) {
    turn.artifactCheckSent = true;
    return { check: { continue: marker + ' ' + advice.join(' ') + ' No repitas la escritura.' } };
  }
  if (ranges.length)
    return {
      message:
        'No pude confirmar que los valores guardados coincidan con los solicitados. Revisa el rango antes de volver a editarlo.',
    };
  if (listing) return { message: 'No pude confirmar el traslado. Revisa las carpetas de origen y destino.' };
  if (turn.outputPaths?.size) return { message: 'Queda pendiente abrir y revisar el archivo generado.' };
}

function requestedDraftOnly(text = '') {
  const request = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const positive = request.replace(
    /\b(?:(?:no (?:lo |la |se )?|sin )(?:envi|mand)\w+|(?:do not|don['’]t|without|never) send(?:ing)?)\b/g,
    '',
  );
  return (
    (positive !== request || /\b(?:borrador(?:es)?|drafts?)\b/.test(request)) &&
    !/\b(?:envi|reenvi|mand|remit|send|forward)\w*\b/.test(positive)
  );
}

function turnOutcome(turn, answer, text) {
  if (turn.permissionBlocks?.size) return action(turn.permissionBlocks.values().next().value);
  if (!hasTools(turn)) return {};
  if (turn.unconfirmedSends?.size)
    return action('No se confirmó el envío. Comprueba Enviados o el canal de Slack antes de volver a intentarlo.');
  if (turn.unsent?.size && !requestedDraftOnly(turn.requestText))
    return action(
      'No se envió el correo. Revisa el borrador en tu cuenta o pide al agente que lo prepare para enviar.',
    );
  if (turn.connectionRequested) return action('La tarea quedó pendiente. Conecta la app y pulsa Continuar.');
  if (turn.discarded && !turn.pendingProposal)
    return {
      outcome: 'fallo',
      summary:
        turn.discarded === 'mail_send'
          ? 'Envío descartado. El borrador sigue en tu cuenta.'
          : 'Publicación en Slack descartada.',
    };
  if (answer.stopReason === 'error' || answer.errorMessage)
    return { outcome: 'fallo', summary: 'El agente no pudo terminar el turno.' };
  if (answer.stopReason !== 'stop' || !text.trim()) return action('Queda pendiente terminar el turno.');
  if (turn.disconnected?.size)
    return action('No se pudo consultar la fuente. Conecta la cuenta en Complementos y vuelve a pedir la consulta.');
  if (turn.pendingProposal) return action('Revisa la propuesta y aprueba la creación del agente.');
  const { unchecked, blocked, sheets } = pendingOutput(turn);
  if (
    unchecked.length ||
    blocked.length ||
    sheets.length ||
    turn.computerChecks?.size ||
    turn.ranges?.size ||
    turn.directories?.size ||
    turn.outputPaths?.size ||
    turn.uncertain
  )
    return action(CHECK);
  if (turn.remaining?.length || turn.report === 'needs_input' || /NECESITA ENTRADA:/i.test(text))
    return action('Quedan pasos o datos pendientes.');
  if (
    turn.failed?.length ||
    turn.report === 'blocked' ||
    /BLOQUEADO:/i.test(text) ||
    turn.executionFailed ||
    turn.errors?.size
  )
    return { outcome: 'fallo', summary: 'No se pudo completar la tarea.' };
  const formatError = skillResult.mismatch(turn, text);
  if (formatError) return action(formatError);
  const verified = turn.observed || turn.fileChecks?.size;
  if (!verified) return action(CHECK);
  const line = sanitizeProviderError(text.trim().split(/[\r\n]/, 1)[0]);
  const summary = turn.rangeVerified
    ? 'Los valores guardados coinciden con los solicitados.'
    : turn.moved
      ? 'Se comprobó el traslado por nombre y tamaño.'
      : require('./agent-compaction').redactSecrets(line).replace(/\s+/g, ' ').slice(0, 180);
  return { outcome: 'exito', summary };
}

function appendNotice(answer, text, notice) {
  if (!notice || text.includes(notice)) return;
  if (BARE_SUCCESS.test(text.trim())) answer.content = [];
  else if (!Array.isArray(answer.content)) answer.content = text ? [{ type: 'text', text }] : [];
  answer.content.push({ type: 'text', text: (answer.content.length ? '\n\n' : '') + notice });
}

function finishOutcome(turn, answer) {
  if (turn.missingFile && answer.stopReason === 'stop') {
    require('./agent-source-status').finishMissing(turn, answer);
    if (turn.permissionBlocks?.size)
      appendNotice(answer, messageText(answer.content), [...new Set(turn.permissionBlocks.values())].join('\n'));
    skillResult.assess(turn, answer, messageText(answer.content));
    return require('./agent-skill-usage').annotate(turn, answer);
  }
  const text = messageText(answer.content);
  const result = turnOutcome(turn, answer, text);
  if (turn.permissionBlocks?.size) {
    const reasons = [...new Set(turn.permissionBlocks.values())].filter((reason) => !text.includes(reason));
    appendNotice(answer, text, reasons.join('\n'));
  } else if (turn.blockedEffect && BARE_SUCCESS.test(text.trim()))
    answer.content = [
      { type: 'text', text: 'Una operación quedó bloqueada. Revisa la solicitud antes de reintentarlo.' },
    ];
  if (
    !turn.permissionBlocks?.size &&
    result.outcome === 'requiere_accion' &&
    (turn.unsent?.size ||
      turn.unconfirmedSends?.size ||
      turn.connectionRequested ||
      turn.disconnected?.size ||
      turn.pendingProposal)
  ) {
    appendNotice(answer, text, result.summary);
  }
  Object.assign(answer, result);
  require('./agent-skill-usage').annotate(turn, answer);
  skillResult.assess(turn, answer, messageText(answer.content));
}

function recordRound(turn, history, rounds) {
  if (!rounds && !turn.segments) return;
  if (!turn.usedTools && !turn.toolCallIds.size) turn.uncertain = true;
  turn.usedTools = true;
  const start = history.findLastIndex((message) => message.role === 'assistant');
  const content = history[start]?.content;
  const calls = new Map(
    (Array.isArray(content) ? content : [])
      .filter((block) => block.type === 'toolCall')
      .map((call) => [call.id, callSignature(call.name, call.arguments)]),
  );
  for (const message of history.slice(start + 1)) {
    if (message.role !== 'toolResult') continue;
    const key = calls.get(message.toolCallId) ?? message.toolCallId;
    if (message.isError) {
      if (['mail_send', 'slack_post'].includes(message.toolName) && !turn.rejected?.has(key))
        (turn.unconfirmedSends ??= new Set()).add(key);
      if (message.content?.some?.((part) => part.text?.includes('Tool call blocked:'))) {
        turn.uncertain = true;
        if (shared.toolSpecs.get(message.toolName)?.gated) turn.blockedEffect = true;
      }
      (turn.errors ??= new Set()).add(key);
    } else turn.errors?.delete(key);
  }
}

module.exports = { cancellationOutcome, action, hasTools, observeTool, finishOutcome, recordRound, outputCheck };
