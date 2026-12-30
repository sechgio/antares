'use strict';

function textOf(message) {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content;
  return (message.content || [])
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('');
}

function toolResultText(name, message) {
  const card = { profile_propose: '{"profile_proposal":', connection_request: '{"connection_request":' }[name];
  if (card && !message.isError && Array.isArray(message.content)) {
    const proposal = message.content.find((block) => block?.type === 'text' && block.text?.startsWith(card));
    if (proposal) return proposal.text;
  }
  return textOf(message);
}

function sanitizeUndo(undo) {
  if (!undo || typeof undo !== 'object') return null;
  return {
    available: undo.available === true,
    ...(undo.kind === 'delete' || undo.kind === 'restore' ? { kind: undo.kind } : {}),
    ...(typeof undo.reason === 'string' && undo.reason ? { reason: undo.reason } : {}),
    ...(typeof undo.undone_at === 'number' ? { undone_at: undo.undone_at } : {}),
  };
}

function matchingEffect(name, result, candidate) {
  if (!result || !candidate || candidate.method !== name) return null;
  if (
    candidate.recovered === true &&
    candidate.status === 'succeeded' &&
    /interrump|inciert/i.test(textOf(result.msg))
  ) {
    return candidate;
  }
  const allowed = result.msg.isError ? ['failed', 'uncertain'] : ['succeeded', 'submitted'];
  return allowed.includes(candidate.status) ? candidate : null;
}

function receiptStatus(text, fallback) {
  let receipt;
  try {
    receipt = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return fallback;
    throw error;
  }
  if (receipt?.queued === true || receipt?.submitted === true) return 'submitted';
  if (receipt?.uncertain === true || receipt?.interrupted === true) return 'interrupted';
  return fallback;
}

function completedCall(name, spec, { msg, entry }, interrupted) {
  let result = toolResultText(name, msg);
  if (!msg.isError) return { result, status: receiptStatus(result, 'done') };
  const diagnostics = entry.data?.diagnostics || [];
  const blocked = diagnostics.some((d) => d?.code === 'blocked' || d?.code === 'tool_unavailable');
  if (blocked && spec?.kind === 'native' && spec.module === 'connections') {
    const prefix = 'Tool call blocked: ';
    const diagnostic = diagnostics.find(
      (d) => d?.code === 'blocked' && typeof d.message === 'string' && d.message.startsWith(prefix + '{"error":'),
    );
    if (diagnostic) result = diagnostic.message.slice(prefix.length);
  }
  const aborted = diagnostics.some((d) => d?.code === 'aborted');
  if (aborted) result = result.replace(/\n?<harness>\n[\s\S]*?\n<\/harness>\s*$/, '') || interrupted;
  return { result, status: receiptStatus(result, blocked ? 'denied' : aborted ? 'interrupted' : 'failed') };
}

function callState({ call, spec, result, pending, slot, live, interrupted }, effect) {
  if (effect?.recovered) {
    return {
      status: 'done',
      result: JSON.stringify({ recovered: true, detail: 'La escritura terminó antes de cerrar la aplicación' }),
    };
  }
  if (result) return completedCall(call.name, spec, result, interrupted);
  if (pending) return { status: 'pending', result: null };
  if (slot ? slot.status === 'done' : !live) return { status: 'interrupted', result: interrupted };
  const running = slot?.status === 'running';
  return {
    status: running ? 'running' : 'queued',
    result: null,
    ...(slot?.output ? { output: slot.output } : {}),
    ...(running && slot.startedAt ? { started_at: slot.startedAt } : {}),
  };
}

function projectCall(input) {
  const { call, spec, legacy, pending, result, candidate } = input;
  const effect = matchingEffect(call.name, result, candidate);
  const undo = sanitizeUndo(effect?.undo);
  return {
    id: call.id,
    name: call.name,
    params: call.arguments || {},
    gated: legacy?.gated !== undefined ? !!legacy.gated : !!spec?.gated,
    dispatch_id: effect?.call_id || null,
    channel: pending?.channel || effect?.channel || spec?.channel || null,
    approval_source: effect?.approval_source && effect.approval_source !== 'none' ? effect.approval_source : null,
    ...(effect?.recovered || effect?.retried ? { recovered: true } : {}),
    ...(undo ? { undo } : {}),
    ...callState(input, effect),
  };
}

module.exports = { projectCall, textOf };
