'use strict';

const { policyForWindow } = require('./agent-compaction');
const { hardCompactRatio } = require('../shared/agent-context.json');

// @external(Pi Durable) estimateContext localiza por identidad el mismo mensaje en contributions y messages.
function measuredContext(view, estimateWholeContext) {
  const replacements = new Map();
  for (const message of view.messages) {
    if (message.role !== 'assistant' || !(estimateWholeContext || message.antaresContextUsage)) continue;
    const { antaresContextUsage, ...rest } = message;
    replacements.set(message, { ...rest, usage: estimateWholeContext ? { totalTokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } : antaresContextUsage });
  }
  if (!replacements.size) return view;
  const measured = (message) => replacements.get(message) ?? message;
  return { ...view, messages: view.messages.map(measured), contributions: view.contributions.map((row) => row.map(measured)) };
}

async function measurePreparedContext(view, model, policy) {
  if (!policy.enabled || !model?.contextWindow) return measuredContext(view);
  const { estimateMessageTokens } = await import('@earendil-works/pi-ai/utils/estimate');
  const estimated = view.messages.reduce((total, message) => total + estimateMessageTokens(message), 0);
  // @external(Pi Durable) El motor usa la medición del último prompt, que el proveedor recibió después del recorte.
  return measuredContext(view, estimated > model.contextWindow - policy.reserveTokens);
}

// @external(Pi Durable 1.0.4) La generación y la compactación eligen el corte con la configuración global antes de llamar a beforeCompact.
function withModelPolicy(handler, policy, phase, current) {
  return async (task, runtime, context) => {
    if (phase === 'prepare') await require('./agent-attention').beforePrepare(runtime, context);
    const ref = task.state.checkpoint.model ?? (await runtime.agent(context)).model;
    const model = ref && runtime.models.getModel(ref.provider, ref.modelId);
    const compaction = policyForWindow(policy, model?.workingWindow);
    let hard;
    if (phase === 'prepare' && model && policy.enabled) {
      const { sessions, sessionForConversation } = require('./agent-shared');
      const session = (await sessions())[await sessionForConversation(runtime.conversationId, runtime, context)];
      const threshold = session && require('./agent-compaction-threshold').effectiveThreshold(session, model);
      if (threshold && threshold.source !== 'recommended') hard = threshold.compact;
      else if (model.workingWindow) hard = Math.ceil(model.workingWindow * hardCompactRatio);
    }
    const settings = runtime.settings;
    const readContext = runtime.context.bind(runtime);
    const cutoff = phase === 'select'
      ? require('./agent-checkpoint').cutoffFor(runtime.conversationId, task.input.instructions)
      : undefined;
    const compactionView = {};
    const properties = {
      compactionView: { configurable: true, value: compactionView },
      settings: { configurable: true, value: { ...settings, compaction: hard ? { ...compaction, backgroundTokens: 0 } : compaction } },
      requestCutoff: { configurable: true, value: task.state.checkpoint.cutoff },
      context: { configurable: true, value: async (id, ctx, tail) => {
        const range = current && (cutoff || typeof tail === 'number') ? { ...tail, at: cutoff ?? tail } : cutoff ?? tail;
        const view = await readContext(id, ctx, range);
        if (phase === 'select') compactionView.selected = view;
        return current && phase === 'prepare' ? measurePreparedContext(view, scopedModel, compaction) : measuredContext(view);
      } },
    };
    let scopedModel = model;
    if (hard) {
      // @external(Pi Durable) El disparador usa tokens > contextWindow - reserveTokens antes de preparar el envío.
      const contextWindow = hard - 1 + compaction.reserveTokens;
      scopedModel = { ...model, contextWindow };
      properties.models = { configurable: true, value: Object.create(runtime.models, {
        getModel: { value: () => scopedModel },
      }) };
    }
    if (!current) return handler(task, Object.create(runtime, properties), context);
    // @external(Pi Durable 1.12) El motor identifica sus sesiones de proveedor por la identidad de Runtime.
    const originals = Object.getOwnPropertyDescriptors(runtime);
    Object.defineProperties(runtime, properties);
    try {
      return await handler(task, runtime, context);
    } finally {
      for (const key of Object.keys(properties)) {
        if (originals[key]) Object.defineProperty(runtime, key, originals[key]);
        else delete runtime[key];
      }
    }
  };
}

function compactionRegistry(pi, registry, policy, current) {
  const adapted = new Map();
  for (const [task, names] of [
    [pi.GenerationTask, ['prepare', 'request', 'poll']],
    [pi.CompactionTask, ['select']],
  ]) {
    const phases = { ...task.definition.phases };
    for (const name of names) phases[name] = withModelPolicy(phases[name], policy, name, current);
    adapted.set(task, pi.defineTask({ ...task.definition, phases }));
  }
  const resolve = (task) => adapted.get(task) || task;
  return {
    subscribe: (listener) => registry.subscribe(listener),
    snapshot() {
      const view = registry.snapshot();
      return {
        installed: () => view.installed(),
        extension: (name) => view.extension(name),
        tools: () => view.tools(),
        sections: () => view.sections(),
        tasks: () => view.tasks().map(resolve),
        task: (name) => resolve(view.task(name)),
      };
    },
  };
}

module.exports = { compactionRegistry };
