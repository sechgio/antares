'use strict';

const path = require('node:path');
const { stableJson } = require('./stable-json');
const {
  invalidateEditedReceipts,
  pendingOutput,
  recordOutputEvidence,
  startFileCheck,
} = require('./agent-output-evidence');

const MAX_RECEIPTS = 16;
const SHA256 = /^[a-f0-9]{64}$/;
const FILE_EFFECTS = new Set(['fs_write', 'fs_edit']);
const RECEIPT_TOOLS = new Set([...FILE_EFFECTS, 'fs_read', 'file_read', 'document_generate']);

function parseReceipt(message) {
  let parsed;
  for (const { type, text } of message.content || []) {
    if (type !== 'text') continue;
    try {
      const candidate = JSON.parse(text);
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
      if (parsed) return null;
      parsed = candidate;
    } catch {
      // Hook annotations can add ordinary text alongside the tool result.
    }
  }
  return parsed;
}

function pdfReceipt(result) {
  const artifact = result?.artifact;
  if (
    result?.generated === false ||
    typeof artifact?.id !== 'string' ||
    !artifact.id ||
    !Array.isArray(artifact.files) ||
    artifact.files.length < 1 ||
    artifact.files.length > MAX_RECEIPTS
  )
    return null;
  if (
    !artifact.files.every(
      (file) =>
        file?.mime === 'application/pdf' &&
        typeof file.path === 'string' &&
        path.isAbsolute(file.path) &&
        typeof file.sha256 === 'string' &&
        SHA256.test(file.sha256) &&
        Number.isSafeInteger(file.pages) &&
        file.pages > 0 &&
        Number.isSafeInteger(file.size) &&
        file.size > 0,
    )
  )
    return null;
  return {
    criterion: 'pdf_structure',
    artifact_id: artifact.id,
    files: artifact.files.map(({ path: target, sha256: version, pages }) => ({ target, version, pages })),
  };
}

function isUnrecognizedEffect(name, spec) {
  return (
    (spec?.gated || ['shell_run', 'shell_job_start'].includes(name)) &&
    spec?.kind !== 'meta' &&
    !RECEIPT_TOOLS.has(name)
  );
}

function observe(state, call, message, specs) {
  const name = call.name;
  const args = call.arguments || {};
  const spec = specs.get(name);
  if (isUnrecognizedEffect(name, spec)) state.unknownEffect = true;
  const receiptTool = RECEIPT_TOOLS.has(name);
  const result = receiptTool ? parseReceipt(message) : undefined;
  if (!message.isError && (spec || name === 'mcp_call' || name === 'subagent_run'))
    invalidateEditedReceipts(state.turn, { ...spec, name }, args, result);
  if (!receiptTool) return;
  const failed = message.isError || !result || result.uncertain === true;
  if (name === 'document_generate') {
    const key = stableJson(args);
    const receipt = !failed && pdfReceipt(result);
    if (receipt) {
      state.pdf.set(receipt.artifact_id, receipt);
      state.failedPdf.delete(key);
    } else state.failedPdf.add(key);
    return;
  }
  if (FILE_EFFECTS.has(name)) {
    startFileCheck(state.turn, args, false, name);
    if (![...(state.turn.fileChecks?.values() || [])].some((check) => check.path === args.path))
      state.unknownEffect = true;
  }
  recordOutputEvidence(state.turn, name, args, result, failed, call.id);
}

function noteCalls(calls, message) {
  for (const block of message?.content || []) {
    if (block.type === 'toolCall' && typeof block.id === 'string') calls.set(block.id, block);
  }
}

// The task may settle after process restart. Use only calls/results within its
// durable submission, never the live state of another turn or the final prose.
function taskRunEvidence(entries, specs = new Map()) {
  const state = {
    turn: { toolCallIds: new Map(), excelReceipts: new Map() },
    pdf: new Map(),
    failedPdf: new Set(),
    unknownEffect: false,
  };
  const calls = new Map();
  for (const entry of entries) {
    const message = entry.model?.[0];
    if (entry.kind === 'pi.assistant') noteCalls(calls, message);
    if (entry.kind !== 'pi.tool-result') continue;
    const call = calls.get(message?.toolCallId);
    if (!call || call.name !== message.toolName) continue;
    calls.delete(call.id);
    observe(state, call, message, specs);
  }
  for (const call of calls.values()) {
    if (
      FILE_EFFECTS.has(call.name) ||
      call.name === 'document_generate' ||
      isUnrecognizedEffect(call.name, specs.get(call.name))
    )
      state.unknownEffect = true;
  }
  const pending = pendingOutput(state.turn);
  const files = [...(state.turn.fileChecks?.values() || [])]
    .filter((check) => check.verified)
    .map(({ path: target, digest: version }) => ({ criterion: 'file_content', target, version }));
  const outputs = [...files, ...state.turn.excelReceipts.values(), ...state.pdf.values()];
  const changed = files.length > 0 || state.pdf.size > 0;
  const incomplete =
    state.unknownEffect ||
    pending.unchecked.length ||
    pending.blocked.length ||
    pending.sheets.length ||
    state.failedPdf.size ||
    outputs.length > MAX_RECEIPTS;
  return {
    status: outputs.length && !incomplete ? 'checked' : 'unverified',
    outputs: outputs.slice(0, MAX_RECEIPTS),
    ...(incomplete ? { incomplete: true } : {}),
    ...(changed ? { changed: true } : {}),
  };
}

module.exports = { taskRunEvidence };
