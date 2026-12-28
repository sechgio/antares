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

function compactionRegistry(pi, registry, policy) {
  if (!policy.enabled) return registry;
  const adapted = new Map();
  for (const [task, names] of [
    [pi.GenerationTask, ['prepare', 'request', 'poll']],
    [pi.CompactionTask, ['select']],
  ]) {
    const phases = { ...task.definition.phases };
    for (const name of names) phases[name] = withModelPolicy(phases[name], policy);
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
