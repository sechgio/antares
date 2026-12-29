'use strict';

const { policyForWindow } = require('./agent-compaction');

// @external(Pi Durable 1.0.4) La generación y la compactación eligen el corte con la configuración global antes de llamar a beforeCompact.
function withModelPolicy(handler, policy) {
  return async (task, runtime, context) => {
    const ref = task.state.checkpoint.model ?? (await runtime.agent(context)).model;
    const model = ref && runtime.models.getModel(ref.provider, ref.modelId);
    const compaction = policyForWindow(policy, model?.workingWindow);
    if (compaction === policy) return handler(task, runtime, context);
    const scoped = Object.create(runtime, {
      settings: { get: () => ({ ...runtime.settings, compaction }) },
    });
    return handler(task, scoped, context);
  };
}

const EMPTY_USAGE = { totalTokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

async function measureFullContext(view, model, policy) {
  if (!model?.contextWindow) return view;
  const { estimateMessageTokens } = await import('@earendil-works/pi-ai/utils/estimate');
  const size = view.messages.reduce((total, message) => total + estimateMessageTokens(message), 0);
  if (size <= model.contextWindow - policy.reserveTokens) return view;

  // @external(Pi Durable) La última medición del proveedor corresponde al prompt que recibió después del recorte.
  const replacements = new Map(view.messages.filter(({ role }) => role === 'assistant').map((message) =>
    [message, { ...message, usage: EMPTY_USAGE }],
  ));
  const measured = (message) => replacements.get(message) ?? message;
  return { ...view, messages: view.messages.map(measured), contributions: view.contributions.map((row) => row.map(measured)) };
}

function withCurrentModelPolicy(handler, policy, phase) {
  return async (task, runtime, context) => {
    const ref = task.state.checkpoint.model ?? (await runtime.agent(context)).model;
    const model = ref && runtime.models.getModel(ref.provider, ref.modelId);
    const compaction = policyForWindow(policy, model?.workingWindow);
    const original = Object.getOwnPropertyDescriptors(runtime);
    Object.defineProperty(runtime, 'settings', { configurable: true, value: { ...runtime.settings, compaction } });
    if (phase === 'prepare') {
      const contextAt = runtime.context.bind(runtime);
      Object.defineProperty(runtime, 'context', {
        configurable: true,
        value: async (...args) => measureFullContext(await contextAt(...args), model, compaction),
      });
    }
    // @external(Pi Durable 1.12) El motor identifica sus sesiones de proveedor por la identidad de Runtime.
    try {
      return await handler(task, runtime, context);
    } finally {
      Object.defineProperty(runtime, 'settings', original.settings);
      Object.defineProperty(runtime, 'context', original.context);
    }
  };
}

function compactionRegistry(pi, registry, policy, current) {
  if (!policy.enabled) return registry;
  const adapt = current ? withCurrentModelPolicy : withModelPolicy;
  const adapted = new Map();
  for (const [task, names] of [
    [pi.GenerationTask, ['prepare', 'request', 'poll']],
    [pi.CompactionTask, ['select']],
  ]) {
    const phases = { ...task.definition.phases };
    for (const name of names) phases[name] = adapt(phases[name], policy, name);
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
