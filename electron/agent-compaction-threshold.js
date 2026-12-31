'use strict';

const { shared, commitSessions, validation, notFound } = require('./agent-shared');
const { policyForWindow, thresholdsFor } = require('./agent-compaction');
const { requestBudget } = require('./agent-request-budget');
const { hardCompactRatio, compactRatio } = require('../shared/agent-context.json');

function effectiveThreshold(session, model) {
  const providers = require('./agent-provider-registry');
  model ??= shared.state.models.getModel(session.provider, session.model);
  const window = model?.workingWindow || providers.contextWindowFor(session);
  const policy = policyForWindow(shared.state.compaction, window);
  const native = thresholdsFor(policy, model?.contextWindow || providers.compactionWindowFor(session));
  const max = model?.workingWindow
    ? Math.min(Math.floor(window * hardCompactRatio), requestBudget(window, model.maxTokens))
    : native.compact;
  const min = Math.min(max, Math.max(1, policy.keepRecentTokens + 1));
  const recommended = model?.workingWindow ? Math.floor(window * compactRatio) : native.compact;
  const override = session.compaction_threshold_tokens;
  const source = override != null ? 'session' : policy.thresholdTokens != null ? 'workspace' : 'recommended';
  const compact = Math.max(min, Math.min(max, override ?? policy.thresholdTokens ?? recommended));
  return { compact, warn: Math.max(0, compact - policy.backgroundTokens), source, min, max, enabled: policy.enabled };
}

async function setThreshold({ id, threshold_tokens: value }) {
  return commitSessions((map) => {
    if (!Object.hasOwn(map, id) || map[id].deleted || map[id].delegation) throw notFound('Sesión no disponible');
    const session = map[id];
    const { min, max } = effectiveThreshold(session);
    if (value === null) delete session.compaction_threshold_tokens;
    else {
      if (!Number.isSafeInteger(value) || value < min || value > max)
        throw validation(`Indica un umbral entre ${min} y ${max} tokens.`);
      session.compaction_threshold_tokens = value;
    }
    return effectiveThreshold(session);
  });
}

module.exports = { effectiveThreshold, setThreshold };
