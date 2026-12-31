'use strict';

const { connectionErrorResult } = require('./cloud-connector-common');
const { shared, bridge, aborted, dispatchCallId, requireSession } = require('./agent-shared');
const policyEngine = require('./agent-policy-engine');
const { nativeContext, toolEnabled } = require('./agent-tool-registry');
const { noteSecurityReview, callSignature } = require('./agent-turn-state');
const { redactText: redactTurnSecrets } = require('./turn-log');

const { MANUAL_ONLY } = policyEngine;
const { reviewRisk, permissionLabel, temporaryAllowed, resolvePermission } = require('./agent-tool-permissions');
const approvalChecks = new Set();
let approvalRevision = 0;

function beginApprovalCheck(sessionId, callId) {
  const check = { sessionId, callId };
  approvalChecks.add(check);
  approvalRevision += 1;
  return () => {
    approvalChecks.delete(check);
    approvalRevision += 1;
  };
}

async function pendingUserApprovals(sessionId) {
  for (;;) {
    const revision = approvalRevision;
    const { approvals = [] } = await bridge('agent_internal_approvals_pending', { session_id: sessionId });
    if (!approvals.length) return approvals;
    if (revision !== approvalRevision) continue;
    const checking = new Set();
    for (const check of approvalChecks) {
      if (check.sessionId === sessionId) checking.add(check.callId);
    }
    return approvals.filter((approval) => !checking.has(approval.call_id));
  }
}

function approvalSourceForLease(name, ensured, autoSource, { scoped, rule, mode }) {
  if (name !== 'lease_issue') return autoSource;
  return ensured.lease_consent && scoped?.decision !== 'ask' && rule !== 'ask' && mode !== 'ask' ? 'rule' : null;
}

function automaticApprovalSource(name, { mode, rule }, scoped, neverAutoApprove, webAllowed) {
  return policyEngine.autoApprovalSource({ mode, rule, neverAutoApprove: neverAutoApprove.has(name), webAllowed, scoped });
}

function needsManual(policy, scoped) {
  return policy.manual || scoped?.decision === 'ask' ||
    (policy.level === 'needs_approval' && policy.source !== 'mode');
}

function fullAccessBlock(name, policy, scoped, ensured) {
  const action = {
    __proto__: null,
    mail_send: 'el envío del correo', slack_post: 'la publicación en Slack',
    lease_issue: 'el uso del secreto', task_schedule: 'la programación del encargo',
    skill_create: 'la creación de la habilidad', script_run: 'la ejecución del script',
    shell_run: 'el comando de PowerShell', shell_job_start: 'el comando en segundo plano',
    fs_write: 'la escritura del archivo', fs_edit: 'la edición del archivo', fs_read: 'la lectura del archivo',
    mail_draft: 'el borrador de correo', drafts_save: 'el guardado del borrador',
  }[name] || (name.startsWith('cua_') || name.startsWith('desktop_') ? 'la acción en el escritorio' : name);
  let reason = 'requiere confirmación individual';
  if (scoped?.decision === 'ask' || policy.rule === 'ask' || (!policy.manual && policy.level === 'needs_approval'))
    reason = 'una regla exige confirmación';
  else if (name === 'lease_issue' && !ensured.lease_consent) reason = 'falta autorización para ese secreto y destino';
  else if (policy.level === 'auto_review') reason = 'la revisión automática no pudo autorizar la acción';
  return `Acceso completo bloqueó ${action} porque ${reason}.`;
}

function reportFullBlock(turn, call, reason) {
  if (turn) (turn.permissionBlocks ??= new Map()).set(callSignature(call.name, call.arguments), reason);
  return { block: reason + ' Continúa con las acciones permitidas. No repitas la acción ni uses otra vía.' };
}

async function checkSecurity(deps, admitted, policy, api, context, approval, approvedContext) {
  const { call, session } = admitted;
  const input = policyEngine.securityReviewInput(
    call.name, call.arguments || {}, { ...approvedContext, ...policy.mcpIdentity }, policy.channel,
  );
  if (approval.risk) input.guard_risk = String(approval.risk).slice(0, 20);
  if (approval.risk_reason) input.guard_reason = String(approval.risk_reason).slice(0, 160);
  const review = await policyEngine.reviewSecurity(input, (prompt, _input, options) =>
    deps.securityReviewWithModel(session, prompt, context, options),
  );
  if (review) {
    review.reason = redactTurnSecrets(review.reason);
    if (review.verdict === 'caution') {
      review.reason ||= 'El revisor recomienda comprobar esta acción individualmente.';
      shared.approvalReviews.set(approval.id, review);
    }
    noteSecurityReview(api, call.name, review);
  }
  return review;
}

async function decidePermission(deps, admitted, policy, api, context, ensured, scoped, approvedContext) {
  const { call } = admitted;
  const { approval } = ensured;
  const manual = needsManual(policy, scoped);
  const autoReview = policy.level === 'auto_review';
  let result;
  if (autoReview && !manual) {
    const path = call.arguments?.path;
    const granted = call.name === 'file_read'
      ? approval.resources?.some((item) => path && item.value === path) || undefined
      : policy.granted;
    result = reviewRisk(call, { ...approval, granted });
    if (result.decision === 'allow' && !shared.securityReviewProvider) return { ...result, source: 'smart' };
  } else if (!manual && !MANUAL_ONLY.has(call.name)) {
    const rule = policy.level === 'always_allow' && policy.source !== 'mode' ? 'allow' : policy.rule;
    const channelSource = automaticApprovalSource(call.name, { ...policy, rule }, scoped, deps.NEVER_AUTO_APPROVE,
      () => deps.webAlwaysAllowed(call.name, approvedContext));
    const source = approvalSourceForLease(call.name, ensured, channelSource, { scoped, rule, mode: policy.mode });
    if (source) {
      result = { decision: 'allow', reason: 'Autorización vigente', source };
      if (policy.channel !== 'terminal') return result;
    }
  }
  if (result?.decision === 'deny') return result;
  const review = await checkSecurity(deps, admitted, policy, api, context, approval, approvedContext);
  if (review?.verdict === 'block') return { decision: 'deny', reason: 'Bloqueo del revisor', detail: review.reason };
  if (result?.source) return result;
  if (result?.decision === 'allow' && review?.verdict === 'ok') return { ...result, source: 'smart' };
  if (result?.decision === 'escalate') return result;
  return { decision: 'escalate', reason: manual ? 'Aprobación individual obligatoria' : 'Se requiere confirmación' };
}

function followingFiles(turn, call) {
  const round = turn?.fileRound || [];
  const index = round.findIndex(item => item.id === call.id);
  const batch = [];
  if (index < 0 || !['fs_write', 'fs_edit'].includes(call.name)) return batch;
  for (const item of round.slice(index + 1, index + 50)) {
    if (item.name !== call.name || !item.arguments || typeof item.arguments.path !== 'string') break;
    batch.push({ id: item.id, arguments: item.arguments });
  }
  return batch;
}

function rejected(approval) {
  return 'El usuario rechazó esta acción. No la repitas ni la ejecutes por otra vía.' +
    (approval.reason ? ' Continúa con esta indicación del usuario: ' + approval.reason : '');
}

function applyFilePermissions(result, prior, approval, manual, ensured, policy, scoped) {
  if (result.decision !== 'deny' && prior) {
    if (!prior.approved) result = { decision: 'deny', source: 'manual', reason: 'Excluido por el usuario' };
    else if (prior.fingerprint === approval.fingerprint && !manual && !approval.manual_only &&
        !shared.approvalReviews.has(approval.id)) {
      result = { decision: 'allow', source: 'manual', reason: 'Archivo seleccionado por el usuario' };
    } else result = { decision: 'escalate', reason: 'Revisa el cambio antes de continuar' };
  } else if (result.decision === 'escalate' && ensured.temporary_active && temporaryAllowed(policy, scoped) &&
      !shared.approvalReviews.has(approval.id)) {
    result = { decision: 'allow', source: 'temporary', reason: 'Permiso de 15 minutos vigente' };
  }
  if (approval.manual_only && result.decision === 'allow') result = { decision: 'escalate', reason: 'Revisión individual' };
  return result;
}

async function applyToolDecision(admitted, policy, context, turn, current) {
  const { call, spec, sessionId, enabledName } = admitted;
  if (turn && current.batch && current.source === 'manual') {
    for (const item of current.batch) {
      turn.fileDecisions?.set(item.call_id, { fingerprint: item.fingerprint, approved: current.selected?.includes(item.call_id) });
    }
  }
  if (current.status === 'approved') {
    const latest = resolvePermission(spec, await requireSession(sessionId), shared.globalRules, call.arguments);
    if (latest.level === 'blocked') return { block: 'La regla vigente bloquea esta acción. No la repitas.' };
    if ((policy.manual || needsManual(latest)) && current.source !== 'manual') return { block: 'La acción requiere aprobación individual.' };
    return (await toolEnabled(sessionId, enabledName, context))
      ? undefined
      : { block: `Herramienta deshabilitada en esta conversación: ${enabledName}` };
  }
  if (current.status === 'denied') {
    if (current.source === 'full' && current.reason) return reportFullBlock(turn, call, current.reason);
    if (turn) {
      (turn.rejected ??= new Set()).add(callSignature(call.name, call.arguments));
      if (['mail_send', 'slack_post'].includes(call.name)) {
        turn.unsent?.delete(call.arguments.draft_id);
        turn.discarded = call.name;
      }
    }
    return { block: rejected(current) };
  }
  return { block: 'La aprobación expiró; vuelve a pedírselo al agente' };
}

function deniedToolResult(turn, call, approval, result) {
  if (result.source === 'full') return reportFullBlock(turn, call, result.reason);
  if (result.source === 'manual') {
    (turn.rejected ??= new Set()).add(callSignature(call.name, call.arguments));
    return { block: rejected(approval) };
  }
  return { block: 'El revisor de seguridad bloqueó esta acción: ' + (result.detail || result.reason) };
}

async function resolveToolApproval(deps, admitted, policy, api, context) {
  const { callKey, waitForDecision, scopedDenyBlock } = deps;
  const { call, spec, sessionId } = admitted;
  const { channel, scopedRules, mcpIdentity, unattendedApps } = policy;
  const callId = dispatchCallId(call.id, api.taskId);
  const turn = shared.turns.get(api.conversationId);
  const prior = turn?.fileDecisions?.get(call.id);
  turn?.fileDecisions?.delete(call.id);
  const finishCheck = beginApprovalCheck(sessionId, callId);
  let approval;
  try {
    const approvedContext =
      spec.kind === 'native' ? await nativeContext(spec.name, sessionId, call.arguments || {}) : undefined;
    const scoped = scopedRules.length
      ? policyEngine.evaluateScoped(
          scopedRules,
          policyEngine.extractTargets(call.name, call.arguments || {}, { ...approvedContext, ...mcpIdentity }),
        )
      : null;
    if (scoped?.decision === 'deny') {
      policy.record?.('deny', 'Bloqueo por alcance');
      return scopedDenyBlock(scoped);
    }
    const manual = needsManual(policy, scoped) || (policy.level === 'auto_review' && call.name.startsWith('cua_'));
    if (policy.level === 'auto_review' && call.name === 'fs_read' && typeof call.arguments?.path === 'string') {
      const status = await bridge('agent_internal_path_status', { session_id: sessionId, path: call.arguments.path });
      if (status.exists && status.type === 'file') policy.granted = true;
    }
    const batch = !manual && !prior ? followingFiles(turn, call) : [];
    const ensured = await bridge('agent_internal_approval_ensure', {
      session_id: sessionId,
      call_id: callId,
      method: call.name,
      params: call.arguments || {},
      channel,
      rule_label: permissionLabel(policy, scoped),
      temporary_eligible: temporaryAllowed(policy, scoped),
      ...(batch.length ? { batch } : {}),
      ...(manual ? { manual_only: true } : {}),
      ...(approvedContext ? { context: approvedContext } : {}),
      ...(unattendedApps ? { unattended_apps: unattendedApps } : {}),
    });
    ({ approval } = ensured);
    if (manual && approval.status === 'approved' && approval.source !== 'manual') {
      policy.record?.('deny', 'Aprobación automática no válida');
      return { block: 'La herramienta requiere una aprobación individual.' };
    }
    if (approval.status === 'pending') {
      let result = manual && policy.mode === 'full' ? { decision: 'escalate' }
        : await decidePermission(deps, admitted, policy, api, context, ensured, scoped, approvedContext);
      result = applyFilePermissions(result, prior, approval, manual, ensured, policy, scoped);
      if (result.decision === 'escalate' && policy.mode === 'full') {
        shared.approvalReviews.delete(approval.id);
        result = { decision: 'deny', source: 'full', reason: fullAccessBlock(call.name, policy, scoped, ensured) };
      }
      policy.record?.(result.decision, result.reason);
      if (result.decision !== 'escalate') {
        ({ approval } = await bridge('agent_internal_approval_decide', {
          approval_id: approval.id,
          approve: result.decision === 'allow',
          source: result.source || 'reviewer',
          ...(result.decision === 'deny' && result.source === 'full' && { reason: result.reason }),
        }));
        if (result.decision === 'deny') return deniedToolResult(turn, call, approval, result);
      }
    }
  } catch (err) {
    policy.record?.('deny', 'No se pudo validar la operación o el recurso');
    return { block: connectionErrorResult(err) || String((err && err.message) || err) };
  } finally {
    finishCheck();
  }
  shared.approvalsByCall.set(callKey(sessionId, callId), approval.id);
  shared.liveApprovals.add(approval.id);
  if (approval.status === 'pending') shared.state.decisions?.approval(approval.id);
  require('./agent-projection').notifyChanged(api.conversationId);
  try {
    let current = approval;
    while (current && current.status === 'pending') {
      await waitForDecision(current.id, context);
      if (context && context.abortSignal && context.abortSignal.aborted) throw aborted();
      const next = (await bridge('agent_internal_approval_status', { approval_id: current.id })).approval;
      current = next || { status: 'expired' };
    }
    return await applyToolDecision(admitted, policy, context, turn, current);
  } finally {
    shared.liveApprovals.delete(approval.id);
    shared.approvalReviews.delete(approval.id);
    if (context?.abortSignal?.aborted) {
      await bridge('agent_internal_approval_decide', {
        approval_id: approval.id, approve: false, source: 'stopped',
      });
    }
  }
}

function waitForDecision(approvalId, context) {
  const signal = context && context.abortSignal;
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(aborted());
    let waiters = shared.decisionWaiters.get(approvalId);
    if (!waiters) {
      waiters = new Set();
      shared.decisionWaiters.set(approvalId, waiters);
    }
    const timer = setTimeout(() => done(), 1500);
    const done = () => {
      clearTimeout(timer);
      waiters.delete(done);
      if (!waiters.size) shared.decisionWaiters.delete(approvalId);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      clearTimeout(timer);
      waiters.delete(done);
      if (!waiters.size) shared.decisionWaiters.delete(approvalId);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(aborted());
    };
    waiters.add(done);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function notifyDecision(approvalId) {
  const waiters = shared.decisionWaiters.get(approvalId);
  if (!waiters) return;
  for (const resolve of [...waiters]) resolve();
}

module.exports = { waitForDecision, notifyDecision, rejected, automaticApprovalSource, pendingUserApprovals, resolveToolApproval };
