'use strict';

const { connectionErrorResult } = require('./cloud-connector-common');
const { shared, bridge, aborted, dispatchCallId } = require('./agent-shared');
const policyEngine = require('./agent-policy-engine');
const { nativeContext, toolEnabled } = require('./agent-tool-registry');
const { noteSecurityReview } = require('./agent-turn-state');
const { redactText: redactTurnSecrets } = require('./turn-log');

const MANUAL_ONLY = new Set(['mail_send', 'slack_post']);
const terminalApprovalChecks = new Set();
let terminalApprovalRevision = 0;

function beginTerminalApprovalCheck(channel, sessionId, callId) {
  if (channel !== 'terminal') return () => {};
  const check = { sessionId, callId };
  terminalApprovalChecks.add(check);
  terminalApprovalRevision += 1;
  return () => {
    terminalApprovalChecks.delete(check);
    terminalApprovalRevision += 1;
  };
}

async function pendingUserApprovals(sessionId) {
  for (;;) {
    const revision = terminalApprovalRevision;
    const { approvals = [] } = await bridge('agent_internal_approvals_pending', { session_id: sessionId });
    if (!approvals.some((approval) => approval.channel === 'terminal')) return approvals;
    // Python puede haber leído la solicitud antes de que terminara su revisión.
    if (revision !== terminalApprovalRevision) continue;
    const checking = new Set();
    for (const check of terminalApprovalChecks) {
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
  const source = channelApprovalSource(name, mode, rule, neverAutoApprove, webAllowed);
  if (scoped?.decision === 'ask') return null;
  if (scoped?.decision === 'allow') return 'scoped';
  return source;
}

function channelApprovalSource(name, mode, rule, neverAutoApprove, webAllowed) {
  if (rule === 'allow' && !neverAutoApprove.has(name)) return 'rule';
  if (mode === 'full' && !neverAutoApprove.has(name) && rule !== 'ask') return 'full';
  return rule !== 'ask' && webAllowed() ? 'web' : null;
}

async function resolveToolApproval(deps, admitted, policy, api, context) {
  const { NEVER_AUTO_APPROVE, webAlwaysAllowed, securityReviewWithModel, callKey, waitForDecision, scopedDenyBlock } =
    deps;
  const { call, spec, session, sessionId, enabledName } = admitted;
  const { channel, scopedRules, mcpIdentity, unattendedApps } = policy;
  const callId = dispatchCallId(call.id, api.taskId);
  const finishTerminalCheck = beginTerminalApprovalCheck(channel, sessionId, callId);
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
    if (scoped && scoped.decision === 'deny') return scopedDenyBlock(scoped);
    const ensured = await bridge('agent_internal_approval_ensure', {
      session_id: sessionId,
      call_id: callId,
      method: call.name,
      params: call.arguments || {},
      channel,
      ...(approvedContext ? { context: approvedContext } : {}),
      ...(unattendedApps ? { unattended_apps: unattendedApps } : {}),
    });
    ({ approval } = ensured);
    // Una regla con alcance es más específica que el canal o el modo:
    // ask fuerza revisión manual; allow auto-aprueba incluso herramientas NEVER_AUTO_APPROVE
    // porque el usuario acotó exactamente la operación (comando, ruta, app o dominio).
    const channelSource = automaticApprovalSource(call.name, policy, scoped, NEVER_AUTO_APPROVE, () =>
      webAlwaysAllowed(call.name, approvedContext),
    );
    const autoSource = approvalSourceForLease(call.name, ensured, channelSource, { scoped, rule: policy.rule, mode: policy.mode });
    if (!MANUAL_ONLY.has(call.name) && autoSource && approval.status === 'pending') {
      ({ approval } = await bridge('agent_internal_approval_decide', {
        approval_id: approval.id,
        approve: true,
        source: autoSource,
      }));
    }
    if (!autoSource && approval.status === 'pending') {
      const reviewInput = policyEngine.securityReviewInput(
        call.name,
        call.arguments || {},
        { ...approvedContext, ...mcpIdentity },
        channel,
      );
      if (approval.risk) reviewInput.guard_risk = String(approval.risk).slice(0, 20);
      if (approval.risk_reason) reviewInput.guard_reason = String(approval.risk_reason).slice(0, 160);
      const review = await policyEngine.reviewSecurity(reviewInput, (prompt, _input, reviewOptions) =>
        securityReviewWithModel(session, prompt, context, reviewOptions),
      );
      if (review) {
        review.reason = redactTurnSecrets(review.reason);
        noteSecurityReview(api, call.name, review);
        if (review.verdict === 'block') {
          await bridge('agent_internal_approval_decide', {
            approval_id: approval.id,
            approve: false,
            source: 'reviewer',
          });
          return {
            block: `El revisor de seguridad bloqueó esta acción: ${review.reason || 'riesgo claramente peligroso'}`,
          };
        }
        if (review.verdict === 'caution' && review.reason) shared.approvalReviews.set(approval.id, review);
      }
    }
  } catch (err) {
    return { block: connectionErrorResult(err) || String((err && err.message) || err) };
  } finally {
    finishTerminalCheck();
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
  }
}

module.exports = { automaticApprovalSource, pendingUserApprovals, resolveToolApproval };
