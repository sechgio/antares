'use strict';

const { connectionErrorResult } = require('./cloud-connector-common');
const { shared, bridge, aborted, dispatchCallId } = require('./agent-shared');
const policyEngine = require('./agent-policy-engine');
const { nativeContext, toolEnabled } = require('./agent-tool-registry');
const { noteSecurityReview } = require('./agent-turn-state');
const { redactText: redactTurnSecrets } = require('./turn-log');

const { MANUAL_ONLY } = policyEngine;
const { reviewRisk } = require('./agent-tool-permissions');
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
    noteSecurityReview(api, call.name, review);
    if (review.verdict === 'caution' && review.reason) shared.approvalReviews.set(approval.id, review);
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
    if (source) return { decision: 'allow', reason: 'Autorización vigente', source };
  }
  if (result?.decision === 'deny') return result;
  const review = await checkSecurity(deps, admitted, policy, api, context, approval, approvedContext);
  if (review?.verdict === 'block') return { decision: 'deny', reason: 'Bloqueo del revisor', detail: review.reason };
  if (result?.decision === 'allow' && review?.verdict === 'ok') return { ...result, source: 'smart' };
  if (result?.decision === 'escalate') return result;
  return { decision: 'escalate', reason: manual ? 'Aprobación individual obligatoria' : 'Se requiere confirmación' };
}

async function resolveToolApproval(deps, admitted, policy, api, context) {
  const { callKey, waitForDecision, scopedDenyBlock } = deps;
  const { call, spec, sessionId, enabledName } = admitted;
  const { channel, scopedRules, mcpIdentity, unattendedApps } = policy;
  const callId = dispatchCallId(call.id, api.taskId);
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
    const ensured = await bridge('agent_internal_approval_ensure', {
      session_id: sessionId,
      call_id: callId,
      method: call.name,
      params: call.arguments || {},
      channel,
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
      const result = await decidePermission(deps, admitted, policy, api, context, ensured, scoped, approvedContext);
      policy.record?.(result.decision, result.reason);
      if (result.decision !== 'escalate') {
        ({ approval } = await bridge('agent_internal_approval_decide', {
          approval_id: approval.id,
          approve: result.decision === 'allow',
          source: result.source || 'reviewer',
        }));
        if (result.decision === 'deny') {
          return { block: 'El revisor de seguridad bloqueó esta acción: ' + (result.detail || result.reason) };
        }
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
  require('./agent-projection').notifyChanged(api.conversationId);
  try {
    let current = approval;
    while (current && current.status === 'pending') {
      await waitForDecision(current.id, context);
      if (context && context.abortSignal && context.abortSignal.aborted) throw aborted();
      const next = (await bridge('agent_internal_approval_status', { approval_id: current.id })).approval;
      current = next || { status: 'expired' };
    }
    if (current.status === 'approved') {
      return (await toolEnabled(sessionId, enabledName, context))
        ? undefined
        : { block: `Herramienta deshabilitada en esta conversación: ${enabledName}` };
    }
    if (current.status === 'denied') return { block: 'El usuario rechazó esta acción' };
    return { block: 'La aprobación expiró; vuelve a pedírselo al agente' };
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

module.exports = { automaticApprovalSource, pendingUserApprovals, resolveToolApproval };
