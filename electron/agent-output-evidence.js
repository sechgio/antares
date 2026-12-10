'use strict';

const { createHash } = require('node:crypto');
const path = require('node:path');
const { stableJson } = require('./stable-json');

const OBSERVE_EXCLUDED_MODULES = new Set(['agent', 'plan', 'agenda']);
const OBSERVE_TOOL_NAMES = new Set([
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

function completeObservation(spec, message) {
  if (!countsAsObservation(spec) || message.isError) return false;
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

function fileKey(value) {
  const normalized = path.normalize(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function startFileCheck(turn, args, blocked) {
  if (
    typeof args.path !== 'string' ||
    typeof args.content !== 'string' ||
    /\.(?:docx|xlsx?|xlsm|pdf|png|jpe?g|webp|bmp|gif|tiff?)$/i.test(args.path)
  )
    return;
  const key = fileKey(args.path);
  const digest = createHash('sha256').update(args.content).digest('hex');
  turn.fileChecks ||= new Map();
  const previous = turn.fileChecks.get(key);
  if (blocked && previous?.digest === digest) return;
  turn.fileChecks.set(key, { path: args.path, digest, blocked });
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
    spec.name === 'fs_write' && typeof args.path === 'string' && turn.fileChecks?.has(fileKey(args.path));
  return spec.gated && !trackedWrite;
}

function matchesReconciliation(requested, result) {
  return result?.complete === true && result.criterion === 'excel_reconciliation' && requested.length === 2 &&
    Array.isArray(result.sources) && result.sources.length === 2 && requested.every((request, index) => {
      const source = result.sources[index];
      return source && !source.error && typeof request?.path === 'string' && path.isAbsolute(request.path) &&
        matchesDestination(request.path, source.path) && request.sheet === source.sheet && request.key === source.key &&
        (request.value ?? null) === source.value && /^\d+$/.test(source.mtime_ns);
    });
}

function recordOutputEvidence(turn, name, args, result, failed, id) {
  if (name === 'file_read' && Array.isArray(args.reconcile)) {
    const key = stableJson(args.reconcile);
    turn.excelChecks ||= new Map();
    turn.excelPages ||= new Map();
    if (!failed && matchesReconciliation(args.reconcile, result)) {
      const revision = result.sources.map((source) => source.mtime_ns).join(':');
      const read = turn.excelPages.get(key);
      const covered = read?.revision === revision ? read.covered : 0;
      const offset = Number.isInteger(args.detail_offset) ? args.detail_offset : 0;
      const end = Number.isInteger(result.next_offset) ? result.next_offset : Infinity;
      const next = offset <= covered ? Math.max(covered, end) : covered;
      if (next === Infinity) {
        turn.excelReceipts?.set(key, {
          criterion: 'excel_reconciliation',
          sources: result.sources.map(({ path: target, sheet, mtime_ns }) => ({
            target,
            sheet,
            version: String(mtime_ns),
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
  if (name === 'fs_write' && typeof args.path === 'string') {
    const check = turn.fileChecks.get(fileKey(args.path));
    if (!check || failed || !matchesDestination(args.path, result.saved_path)) return;
    check.path = result.saved_path;
    check.verified = result.criterion === 'file_content' && result.sha256 === check.digest && result.verified === true;
    turn.toolCallIds.set(id, check.verified);
  }
  if (
    name === 'fs_read' &&
    args.verify_content === true &&
    !failed &&
    result.criterion === 'file_content' &&
    !result.truncated &&
    !result.next_offset &&
    typeof result.path === 'string' &&
    path.isAbsolute(result.path)
  ) {
    for (const check of turn.fileChecks.values()) {
      if (!check.blocked && path.isAbsolute(check.path) && fileKey(check.path) === fileKey(result.path)) {
        check.observed = typeof result.sha256 === 'string' && /^[a-f0-9]{64}$/.test(result.sha256);
        check.verified = result.sha256 === check.digest;
      }
    }
  }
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
  needsWriteObservation,
  observesOtherFile,
  pendingOutput,
  recordOutputEvidence,
  startFileCheck,
  tracksGenericEffect,
};
