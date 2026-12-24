'use strict';

const { createHash } = require('node:crypto');
const { stableJson } = require('./stable-json');
const { countsAsObservation, parseComputerResult, usableObservation } = require('./agent-output-evidence');

const ACTION =
  /^(?:cua_(?:click|drag|scroll|type_text|press_key|hotkey|set_value|invoke_menu|bring_to_front|launch_app)|desktop_(?:click|type|key|scroll|launch|focus)|web_(?:click|type|key|drag|check|select|fill|upload))$/;
const READ = new Set(['cua_window_state', 'desktop_observe', 'web_read', 'web_wait']);
const hash = (value) => createHash('sha256').update(String(value)).digest('hex');

function windowProgress(result) {
  if (!Array.isArray(result?.elements)) return result;
  return {
    pid: result.pid,
    window_id: result.window_id,
    title: result.window_title,
    truncated: result.truncation_reason,
    degraded: result.degraded,
    elements: result.elements.map((item) => [
      item?.role,
      item?.label,
      item?.value,
      item?.enabled,
      item?.focused,
      item?.selected,
      item?.checked,
    ]),
  };
}

function computerBlock(turn, name) {
  if (!ACTION.test(name)) return '';
  if (turn.computerChecks?.has('refused'))
    return 'Acción rechazada. Detente y comunica el motivo. No intentes otra vía.';
  for (const check of turn.computerChecks?.values() || []) {
    if (check.needsRead) {
      return `El efecto anterior no se confirmó. Comprueba el destino con ${check.read} antes de actuar. No repitas un envío incierto.`;
    }
  }
  return '';
}

function windowKey(target) {
  return `cua:${target.pid}:${target.window_id}`;
}

function targetField(result, name, args) {
  const value = name === 'cua_set_value' ? args.value : name === 'cua_type_text' ? args.text : undefined;
  if (value === undefined || !result.target_label || !result.target_role) return null;
  return { role: result.target_role, label: hash(result.target_label), value: hash(value) };
}

function verifyFields(checks, args, result) {
  if (result.pid !== args.pid || result.window_id !== args.window_id) return;
  for (const [key, check] of checks) {
    if (check.windowKey !== windowKey(result)) continue;
    if (check.field) {
      const { label, role, value } = check.field;
      const found = result.elements.filter((item) => item?.role === role && hash(item.label) === label);
      if (found.length !== 1 || !found[0].element_token || found[0].value == null) continue;
      check.needsRead = false;
      if (hash(found[0].value) !== value) continue;
    }
    checks.delete(key);
  }
}

function trackWeb(checks, name, args, result) {
  if (!result.uncertain && !result.unconfirmed?.length) return;
  const check = { read: 'web_read', needsRead: true, origin: result.page_time_origin };
  const fields = name === 'web_check' ? [args] : name === 'web_fill' ? args.fields : null;
  if (!fields?.length) {
    checks.set('web', check);
    return;
  }
  for (const field of fields) {
    const ref = String(field.ref).replace(/\D/g, '');
    if (!result.uncertain && !result.unconfirmed.includes(ref)) continue;
    const expected = name === 'web_check' ? { checked: field.checked === true } : { value: hash(field.text ?? '') };
    checks.set('web:' + check.origin + ':' + ref, { ...check, ref, ...expected });
  }
}

function verifyWeb(checks, page) {
  if (!page?.url || page.truncated || !(page.text || page.elements?.length)) return;
  for (const [key, check] of checks) {
    if (check.read !== 'web_read' || (check.origin != null && check.origin !== page.page_time_origin)) continue;
    if (check.ref) {
      const matches = (page.elements || []).filter((row) => typeof row === 'string' && row.startsWith(check.ref + ' '));
      if (matches.length !== 1) continue;
      check.needsRead = false;
      if (!matchesWebField(matches[0], check)) continue;
    }
    checks.delete(key);
  }
}

function matchesWebField(row, check) {
  const match = /^\d+ [\w-]+(?:\[[\w-]+\])? «[^«»]*»(?: \(([^()]*)\))?(?: = (.*))?$/u.exec(row);
  if (!match) return false;
  if (check.checked !== undefined)
    return match[2] === undefined && match[1]?.split(', ').includes(check.checked ? 'marcado' : 'sin marcar');
  const value = match[2];
  return (
    value != null &&
    value.length < 100 &&
    !value.includes(' [marco]') &&
    !value.includes(' [fuera de vista]') &&
    hash(value) === check.value
  );
}

function resolvesDesktopObservation(result) {
  return !!result && result.error === undefined && result.isError !== true && result.uncertain !== true &&
    !!result.active_window_id;
}

function resolveObservation(turn, name, args, result) {
  const checks = turn.computerChecks;
  if (name === 'desktop_observe') {
    const check = checks.get('desktop');
    if (check && resolvesDesktopObservation(result) &&
        (!check.window || check.window === result.active_window_id))
      checks.delete('desktop');
    return;
  }
  if (!usableObservation(name, result)) return;
  if (name === 'cua_window_state') return verifyFields(checks, args, result);
  verifyWeb(checks, name === 'web_read' ? result : result.page);
}

function trackWindow(checks, name, args, result) {
  const target = { pid: result.pid ?? args.pid, window_id: result.window_id ?? args.window_id };
  const field = targetField(result, name, args);
  const needsRead = !!result.uncertain || ['suspected_noop', 'unverifiable'].includes(result.effect);
  if (!needsRead && !field && !(target.pid && target.window_id)) return;
  const key = windowKey(target);
  const id = field ? `${key}:${field.role}:${field.label}` : key;
  checks.set(id, { read: 'cua_window_state', windowKey: key, needsRead, field });
}

function interactionRefs(matches) {
  const refs = new Set();
  if (!Array.isArray(matches)) return refs;
  for (const row of matches) {
    const match = typeof row === 'string' && /^(\d+)\s.+?«(.+)»/u.exec(row);
    if (match && !match[2].includes(match[1])) refs.add(match[1]);
  }
  return refs;
}

function recordComputerResult(turn, name, args, result) {
  if (name === 'web_find') {
    turn.interactionRefs = interactionRefs(result?.matches);
    return;
  }
  if (!result || (!ACTION.test(name) && !READ.has(name))) return;
  turn.computerChecks ||= new Map();
  const checks = turn.computerChecks;
  if (READ.has(name)) return resolveObservation(turn, name, args, result);
  if (result.effect === 'refused') {
    checks.set('refused', { refused: true });
    return;
  }
  if (!result.uncertain && (result.error !== undefined || result.isError)) return;
  if (name.startsWith('cua_')) {
    trackWindow(checks, name, args, result);
  } else if (name.startsWith('web_')) {
    trackWeb(checks, name, args, result);
  } else if (result.uncertain) {
    checks.set('desktop', { read: 'desktop_observe', window: result.active_window_id, needsRead: true });
  }
}

function messagePlainText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((part) => part && part.type === 'text').map((part) => part.text || '').join(' ');
}

function restoreComputerChecks(turn, messages) {
  if (turn.computerChecks) return;
  turn.computerChecks = new Map();
  const calls = new Map();
  const { CHECK_MARKER } = require('./agent-shared').shared;
  const start = messages.findLastIndex((item) => item.role === 'user' &&
    !messagePlainText(item.content).trimStart().startsWith(CHECK_MARKER));
  for (const message of messages.slice(Math.max(0, start))) {
    if (!Array.isArray(message.content)) continue;
    if (message.role === 'assistant') {
      for (const item of message.content) {
        if (item.type === 'toolCall' && (READ.has(item.name) || ACTION.test(item.name))) calls.set(item.id, item);
      }
    }
    const call = calls.get(message.toolCallId);
    if (message.role !== 'toolResult' || !call || call.name !== message.toolName) continue;
    calls.delete(call.id);
    for (const block of message.content) {
      if (block.type !== 'text') continue;
      const parsed = parseComputerResult(block.text);
      if (!parsed) {
        if (ACTION.test(call.name) && !message.isError)
          recordComputerResult(turn, call.name, call.arguments || {}, { uncertain: true });
        continue;
      }
      if (!message.isError || parsed?.uncertain || parsed?.effect || parsed?.unconfirmed?.length)
        recordComputerResult(turn, call.name, call.arguments || {}, parsed);
      break;
    }
  }
}

function observesResult(spec, result) {
  if (['cua_window_state', 'desktop_observe', 'web_wait'].includes(spec.name))
    return usableObservation(spec.name, result);
  const selfObserves = result?.page || result?.observation || result?.image || result?.screenshot;
  return (countsAsObservation(spec) || selfObserves) && !result?.unconfirmed?.length;
}

function unconfirmedResult(result) {
  return (
    result?.uncertain ||
    result?.unconfirmed?.length ||
    result?.met === false ||
    ['suspected_noop', 'unverifiable', 'refused'].includes(result?.effect)
  );
}

function progressContent(name, parsed, text, image) {
  if (name === 'cua_window_state') return stableJson(windowProgress(parsed) ?? text);
  if (name === 'web_click') return stableJson({ url: String(parsed?.page?.url || '') });
  let outcome = stableJson(parsed ?? text);
  const capture = parsed && (parsed.image || (parsed.observation && parsed.observation.image));
  if (capture && typeof capture.path === 'string') {
    const fingerprint = image ? createHash('sha256').update(image.data).digest('hex') : 'captura';
    outcome = outcome.replaceAll(JSON.stringify(capture.path), JSON.stringify(fingerprint));
  }
  return outcome;
}

function computerCheck(turn, exhausted, marker, answer = '') {
  if (!turn.computerChecks?.size) {
    if (exhausted || turn.refCheckSent || !turn.interactionRefs?.has(answer.trim())) return {};
    turn.refCheckSent = true;
    return {
      check: {
        continue:
          marker +
          ' La respuesta coincide con una referencia interna de web_find. Revisa la etiqueta visible en la lectura anterior. Devuelve el dato pedido, salvo que se haya solicitado expresamente la referencia. No repitas acciones.',
      },
    };
  }
  if (turn.computerChecks.has('refused'))
    return { message: 'La aplicación rechazó la acción. Se detuvo la operación.' };
  const tools = [...new Set([...turn.computerChecks.values()].map((item) => item.read))].join(', ');
  const pending = `Queda por verificar el resultado en la computadora con ${tools}.`;
  if (turn.computerCheckSent || exhausted) return { message: pending };
  turn.computerCheckSent = true;
  return {
    check: {
      continue: `${marker} ${pending} Comprueba el destino exacto sin repetir la acción. Si falta evidencia, explica el bloqueo.`,
    },
  };
}

function trimWindowResult(message, text, max) {
  if (message.toolName !== 'cua_window_state' || message.isError) return null;
  const state = parseComputerResult(text);
  if (!Array.isArray(state?.elements) || state.error !== undefined) return null;
  const short = { projection_truncated: true, elements: [], note: 'Resumen parcial. Afina la consulta con query.' };
  for (const key of [
    'pid', 'window_id', 'window_title', 'app_name', 'window_bounds', 'snapshot_id', 'cached', 'degraded',
    'truncated', 'truncation_reason', 'elements_complete', 'total_element_count', 'returned_element_count',
  ]) {
    if (state[key] !== undefined) short[key] = state[key];
  }
  if (JSON.stringify(short).length > max) return JSON.stringify({ projection_truncated: true, note: short.note });
  let kept = 0;
  for (const element of state.elements) {
    short.elements.push(element);
    if (JSON.stringify(short).length > max) short.elements.pop();
    else kept += 1;
  }
  if (state.next_cursor !== undefined) {
    if (kept === state.elements.length) short.next_cursor = state.next_cursor;
    else short.note = 'Resumen parcial recortado. Vuelve a leer con query; la página no cabe completa.';
  }
  return JSON.stringify(short);
}

function uncertainDestination(name, request, err) {
  if (!err?.uncertain) return {};
  if (name.startsWith('web_')) return { page_time_origin: err.page_time_origin ?? request.context?.page_time_origin };
  if (name.startsWith('cua_') && err.computerTarget)
    return { pid: err.computerTarget.pid, window_id: err.computerTarget.window_id };
  return {};
}

module.exports = {
  uncertainDestination,
  computerCheck,
  observesResult,
  progressContent,
  trimWindowResult,
  unconfirmedResult,
  computerBlock,
  recordComputerResult,
  restoreComputerChecks,
  windowProgress,
};
