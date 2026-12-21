'use strict';

const { createHash } = require('node:crypto');
const path = require('node:path');
const { stableJson } = require('./stable-json');

const SHA256 = /^[a-f0-9]{64}$/;
const TEXT_EFFECTS = new Set(['fs_write', 'fs_edit']);
const OBSERVE_EXCLUDED_MODULES = new Set(['agent', 'plan', 'agenda']);
const OBSERVE_TOOL_NAMES = new Set([
  'cua_window_state',
  'desktop_observe',
  'script_run',
  'web_read',
  'web_find',
  'web_screenshot',
  'web_text',
  'web_console',
  'web_network',
  'web_wait',
]);

function countsAsObservation(spec) {
  if (!spec) return false;
  if (OBSERVE_TOOL_NAMES.has(spec.name)) return true;
  if (spec.gated || spec.kind === 'meta' || spec.replay_safe !== true) return false;
  return !OBSERVE_EXCLUDED_MODULES.has(spec.module);
}

function parseComputerResult(text) {
  try {
    return JSON.parse(text);
  } catch {
    console.warn('No se pudo interpretar el resultado de la herramienta de computadora. Se requiere una nueva lectura.');
    return null;
  }
}

function completeObservation(spec, message) {
  if (!countsAsObservation(spec) || message.isError) return false;
  if (['cua_window_state', 'desktop_observe', 'web_wait'].includes(spec.name)) {
    return (message.content || []).some((block) => {
      if (block.type !== 'text') return false;
      return usableObservation(spec.name, parseComputerResult(block.text));
    });
  }
  if (spec.name !== 'file_read') return true;
  for (const block of message.content || []) {
    if (block.type !== 'text') continue;
    try {
      const result = JSON.parse(block.text);
      return !result?.truncated && (result?.criterion !== 'excel_reconciliation' || result.complete === true);
    } catch {}
  }
  return true;
}

function usableObservation(name, result) {
  if (!result || result.error !== undefined || result.isError || result.uncertain || result.truncated) return false;
  if (name === 'web_wait') return result.met === true;
  if (name === 'desktop_observe')
    return !!result.active_window_id && !result.controls_partial &&
      typeof result.controls_summary === 'string' && !!result.controls_summary.trim();
  if (name !== 'cua_window_state') return true;
  return Number.isSafeInteger(result.pid) && result.pid > 0 &&
    Number.isSafeInteger(result.window_id) && result.window_id > 0 &&
    !result.projection_truncated && !result.cached && !result.degraded &&
    Array.isArray(result.elements) && result.elements.some((element) => element?.role && element.element_token);
}

function fileKey(value) {
  const normalized = path.normalize(value.trim());
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function invalidateFileReceipt(turn, check) {
  for (const id of check.receiptIds || []) turn.toolCallIds?.set(id, false);
  check.receiptIds?.clear();
}

function startFileCheck(turn, args, blocked, method = 'fs_write') {
  if (
    typeof args.path !== 'string' || !args.path.trim() ||
    (method === 'fs_write' && typeof args.content !== 'string') ||
    /\.(?:docx|xlsx?|xlsm|pdf|png|jpe?g|webp|bmp|gif|tiff?)$/i.test(args.path)
  )
    return;
  const key = fileKey(args.path);
  const digest = method === 'fs_write' ? createHash('sha256').update(args.content).digest('hex') : undefined;
  turn.fileChecks ||= new Map();
  const previous = turn.fileChecks.get(key);
  if (blocked && digest && previous?.digest === digest) return;
  if (previous) invalidateFileReceipt(turn, previous);
  turn.fileChecks.set(key, { path: args.path, digest, blocked, method });
}

function needsWriteObservation(turn, args) {
  if (typeof args.path !== 'string') return false;
  const key = fileKey(args.path);
  return [...(turn.fileChecks?.entries() || [])].some(
    ([requested, check]) =>
      !check.blocked && !check.verified && !check.observed && (requested === key || fileKey(check.path) === key),
  );
}

function tracksGenericEffect(spec, turn, args) {
  const trackedWrite =
    TEXT_EFFECTS.has(spec.name) && typeof args.path === 'string' && turn.fileChecks?.has(fileKey(args.path));
  return spec.gated && !trackedWrite && (spec.name === 'script_run' || !OBSERVE_TOOL_NAMES.has(spec.name));
}

function invalidateEditedReceipts(turn, spec, args, result) {
  if (spec.name === 'cua_window_state' || spec.name === 'desktop_observe') return;
  const dynamicEffect = spec.name === 'mcp_call' || spec.name === 'subagent_run';
  if (!dynamicEffect && (spec.kind === 'meta' || (!spec.gated && spec.replay_safe === true))) return;
  const target = mutationTarget(spec.name, args, result);
  for (const check of turn.fileChecks?.values() || []) {
    if (check.method !== 'fs_edit' || !check.verified || (target && target !== fileKey(check.path))) continue;
    invalidateFileReceipt(turn, check);
    check.verified = false;
    check.observed = false;
  }
}

function mutationTarget(name, args, result) {
  if (!TEXT_EFFECTS.has(name) || typeof args.path !== 'string' || !result) return;
  const actual = name === 'fs_edit' ? result.path : result.saved_path;
  if (matchesFileDestination(args.path, actual)) return fileKey(actual);
}

function matchesReconciliation(requested, result) {
  return result?.complete === true && result.criterion === 'excel_reconciliation' && requested.length === 2 &&
    Array.isArray(result.sources) && result.sources.length === 2 && requested.every((request, index) => {
      const source = result.sources[index];
      return source && !source.error && typeof request?.path === 'string' && path.isAbsolute(request.path) &&
        matchesDestination(request.path, source.path) && request.sheet === source.sheet && request.key === source.key &&
        (request.value ?? null) === source.value && /^\d+$/.test(source.mtime_ns) &&
        Number.isSafeInteger(source.size) && source.size >= 0;
    });
}

function recordOutputEvidence(turn, name, args, result, failed, id) {
  if (name === 'file_read' && Array.isArray(args.reconcile)) {
    const key = stableJson(args.reconcile);
    turn.excelChecks ||= new Map();
    turn.excelPages ||= new Map();
    if (!failed && matchesReconciliation(args.reconcile, result)) {
      const revision = stableJson(result.sources.map(({ mtime_ns, size }) => [String(mtime_ns), size]));
      const read = turn.excelPages.get(key);
      const covered = read?.revision === revision ? read.covered : 0;
      const offset = Number.isInteger(args.detail_offset) ? args.detail_offset : 0;
      const end = Number.isInteger(result.next_offset) ? result.next_offset : Infinity;
      const next = offset <= covered ? Math.max(covered, end) : covered;
      if (next === Infinity) {
        turn.excelReceipts?.set(key, {
          criterion: 'excel_reconciliation',
          sources: result.sources.map(({ path: target, sheet, mtime_ns, size }) => ({
            target,
            sheet,
            version: String(mtime_ns),
            size,
          })),
        });
        turn.excelChecks.delete(key);
        turn.excelPages.delete(key);
        return;
      }
      turn.excelReceipts?.delete(key);
      turn.excelPages.set(key, { revision, covered: next });
      const paths = args.reconcile.map((source) => `${source.path} [${source.sheet}]`).join(' y ');
      turn.excelChecks.set(key, `${paths} (faltan detalles desde detail_offset ${next})`);
    } else {
      turn.excelReceipts?.delete(key);
      const failures = Array.isArray(result?.sources) ? result.sources.filter((source) => source?.error) : [];
      const sources = failures?.length ? failures : args.reconcile;
      turn.excelChecks.set(
        key,
        sources
          .map((source) => `${source?.path || 'archivo sin indicar'} [${source?.sheet || 'hoja sin indicar'}]${source?.error ? ` (${source.error})` : ''}`)
          .join(' y '),
      );
      turn.toolCallIds.set(id, false);
    }
    return;
  }
  if (!turn.fileChecks?.size || !result) return;
  if (TEXT_EFFECTS.has(name)) recordFileEffect(turn, name, args, result, failed, id);
  if (name === 'fs_read' && args.verify_content === true) recordFileRead(turn, args, result, failed, id);
}

function recordFileRead(turn, args, result, failed, id) {
  if (failed || !isContentReceipt(result) || typeof args.path !== 'string' || !matchesFileDestination(args.path, result.path)) {
    turn.toolCallIds.set(id, false);
    return;
  }
  for (const check of turn.fileChecks.values()) {
    if (check.blocked || !path.isAbsolute(check.path) || fileKey(check.path) !== fileKey(result.path)) continue;
    check.observed = true;
    check.verified = result.sha256 === check.digest;
    if (!check.verified) invalidateFileReceipt(turn, check);
    else rememberFileReceipt(check, id);
    turn.toolCallIds.set(id, check.verified);
  }
}

function isContentReceipt(result) {
  return result.criterion === 'file_content' && !result.truncated && !result.next_offset && !result.uncertain &&
    typeof result.sha256 === 'string' && SHA256.test(result.sha256);
}

function rememberFileReceipt(check, id) {
  check.receiptIds ||= new Set();
  check.receiptIds.add(id);
}

function recordFileEffect(turn, name, args, result, failed, id) {
  if (typeof args.path !== 'string') return;
  const key = fileKey(args.path);
  const check = turn.fileChecks.get(key);
  if (!check || (check.method && name !== check.method)) return;
  const destination = name === 'fs_edit' ? result.path : result.saved_path;
  if (failed || !matchesFileDestination(args.path, destination)) {
    turn.toolCallIds.set(id, false);
    return;
  }
  check.path = destination;
  const target = fileKey(destination);
  for (const [otherKey, prior] of turn.fileChecks) {
    if (otherKey !== key && path.isAbsolute(prior.path) && fileKey(prior.path) === target) {
      invalidateFileReceipt(turn, prior);
      turn.fileChecks.delete(otherKey);
    }
  }
  if (name === 'fs_edit' && typeof result.expected_sha256 === 'string' && SHA256.test(result.expected_sha256))
    check.digest = result.expected_sha256;
  check.verified = !!check.digest && isContentReceipt(result) && result.sha256 === check.digest && result.verified === true;
  turn.toolCallIds.set(id, check.verified);
  if (check.verified) rememberFileReceipt(check, id);
}

function matchesFileDestination(requested, actual) {
  const request = requested.trim();
  if (!matchesDestination(request, actual)) return false;
  if (path.isAbsolute(request)) return true;
  const relative = fileKey(request);
  if (relative === '.' || relative.split(path.sep).includes('..')) return false;
  return fileKey(actual).endsWith(path.sep + relative);
}

function absolutePaths(values) {
  return values.filter((value) => typeof value === 'string' && path.isAbsolute(value)).map(fileKey);
}

function effectTarget(parsed) {
  return absolutePaths([parsed?.saved_path, parsed?.output_path])[0];
}

function observesOtherFile(target, args, parsed) {
  if (!target) return false;
  const reconcile = Array.isArray(args?.reconcile) ? args.reconcile : [];
  const sources = Array.isArray(parsed?.sources) ? parsed.sources : [];
  const read = absolutePaths([
    args?.path,
    parsed?.path,
    parsed?.source?.path,
    ...reconcile.map((source) => source?.path),
    ...sources.map((source) => source?.path),
  ]);
  return read.length > 0 && !read.includes(target);
}

function matchesDestination(requested, actual) {
  return (
    typeof actual === 'string' &&
    path.isAbsolute(actual) &&
    (!path.isAbsolute(requested) || fileKey(requested) === fileKey(actual))
  );
}

function pendingOutput(turn) {
  const files = [...(turn.fileChecks?.values() || [])].filter((file) => !file.verified);
  const unchecked = files.filter((file) => !file.blocked).map((file) => file.path);
  const blocked = files.filter((file) => file.blocked).map((file) => file.path);
  const sheets = [...(turn.excelChecks?.values() || [])];
  return { unchecked, blocked, sheets };
}

function incompleteOutputPlan(steps, turn) {
  if (!steps.length || steps.some((step) => step?.status !== 'done')) return '';
  if (turn.computerChecks?.size) return 'Comprueba el resultado en la ventana o página correspondiente antes de cerrar el plan.';
  const { unchecked, blocked, sheets } = pendingOutput(turn);
  const targets = [...unchecked, ...blocked, ...sheets];
  return targets.length
    ? `Falta evidencia del resultado exacto de ${targets.join(', ')}. Conserva pendiente el paso correspondiente.`
    : '';
}

module.exports = {
  completeObservation,
  countsAsObservation,
  effectTarget,
  incompleteOutputPlan,
  invalidateEditedReceipts,
  needsWriteObservation,
  observesOtherFile,
  pendingOutput,
  parseComputerResult,
  recordOutputEvidence,
  startFileCheck,
  tracksGenericEffect,
  usableObservation,
};
