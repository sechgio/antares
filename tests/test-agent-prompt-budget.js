'use strict';

const assert = require('node:assert/strict');

const { shared } = require('../electron/agent-shared');
const toolRegistry = require('../electron/agent-tool-registry');
const agentLoop = require('../electron/agent-loop');
const { basePromptEstimate, initialToolsForModel } = require('../electron/agent-prompt-budget');
const BUDGETS = require('../shared/budgets.json');

const DEPS = { defaultToolNames: toolRegistry.defaultToolNames, reminderTexts: agentLoop.reminderTexts };

const TOOL = (name, module, description, gated = false) => ({
  name,
  module,
  description: description || `Herramienta ${name}`,
  gated,
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
});

function fixtureSpecs({ extraCore = [] } = {}) {
  const core = [
    TOOL('fs_list', 'computer'),
    TOOL('fs_read', 'computer'),
    TOOL('document_generate', 'documents'),
    TOOL('drafts_list', 'drafts'),
    TOOL('task_plan', 'plan'),
    TOOL('memory_search', 'agent'),
    TOOL('tools_load', 'agent'),
    TOOL('task_schedule', 'agenda'),
  ];
  const filler = Array.from({ length: 105 }, (_, index) =>
    TOOL(`otra_${index}`, 'otros', `Herramienta ajena al núcleo ${index}`),
  );
  return [...core, ...filler, ...extraCore];
}

const cases = {
  'una ventana pequeña difiere solo herramientas permitidas y recuperables por catálogo': async () => {
    const specs = fixtureSpecs({ extraCore: [TOOL('grande', 'documents', 'a'.repeat(16000))] });
    const small = { workingWindow: 8192, maxTokens: 2048 };
    const defaults = toolRegistry.defaultToolNames(specs);
    const reduced = await initialToolsForModel({ tools_deny: ['task_plan'] }, specs, small);
    assert.deepEqual(reduced, ['tools_load']);
    assert.deepEqual(await initialToolsForModel({ tools: ['grande', 'tools_load'] }, specs, small), ['grande', 'tools_load']);
    assert.deepEqual(await initialToolsForModel({ tools_deny: ['tools_load'] }, specs, small),
      defaults.filter((name) => name !== 'tools_load'));
    assert.deepEqual(await initialToolsForModel(null, specs, { ...small, workingWindow: 256000 }), defaults);
  },
  'shared/budgets.json define un techo positivo para el prompt base': () => {
    const ceiling = Number(BUDGETS.agentPrompt && BUDGETS.agentPrompt.maxTokens);
    assert(Number.isFinite(ceiling) && ceiling > 0, 'falta agentPrompt.maxTokens o no es un techo válido');
    assert(ceiling >= 10_000, 'el techo debe permitir el prompt base vigente');
  },
  'defaultToolNames selecciona solo el núcleo con catálogo grande': () => {
    const specs = fixtureSpecs();
    const names = toolRegistry.defaultToolNames(specs);
    assert(names && names.length < specs.length, 'con más de MAX_DEFAULT_TOOLS herramientas debe filtrar');
    const allowed = new Set(['subagent_run', 'tools_load', 'task_schedule']);
    for (const spec of specs) {
      const inCore =
        ['computer', 'documents', 'drafts', 'agent', 'plan'].includes(spec.module) || allowed.has(spec.name);
      assert.equal(names.includes(spec.name), inCore, `selección inesperada para ${spec.name}`);
    }
  },
  'basePromptEstimate suma sistema, herramientas y avisos y no cambia entre llamadas': async () => {
    const specs = fixtureSpecs();
    const first = await basePromptEstimate(specs, DEPS);
    const second = await basePromptEstimate(specs, DEPS);
    assert.deepEqual(first, second, 'la estimación debe ser determinista');
    assert.equal(first.tokens, first.system + first.tools + first.reminders);
    assert(first.systemWithoutRendering > 1_000, 'el prompt de sistema es parte del total');
    assert(first.system > first.systemWithoutRendering, 'el techo cubre también el módulo visual opcional');
    assert(first.reminders > 100, 'los avisos fijos son parte del total');
    assert.equal(first.toolSelection, 'default');
    assert.equal(first.toolCount, toolRegistry.defaultToolNames(specs).length, 'usa la selección de conversación nueva');
    const grown = await basePromptEstimate(
      fixtureSpecs({
        extraCore: [TOOL('otro_nucleo', 'computer', 'x'.repeat(4_000))],
      }),
      DEPS,
    );
    assert(grown.tokens > first.tokens, 'una herramienta del núcleo más grande sube la estimación');
  },
  'los avisos medidos son los que publican budgetWarning y planReminder': () => {
    const rounds = 33;
    const warned = agentLoop.budgetWarning(
      [
        { role: 'user', content: [] },
        { role: 'toolResult', toolName: 'fs_list', content: [{ type: 'text', text: 'listado' }] },
      ],
      rounds,
    );
    assert.equal(warned[1].content.at(-1).text, agentLoop.budgetWarningText(rounds));

    const turn = { remaining: ['paso'], sincePlan: 10, planReminderAt: 0, planNext: 'revisar planta' };
    const reminded = agentLoop.planReminder(
      [
        { role: 'user', content: [] },
        { role: 'toolResult', toolName: 'fs_list', content: [{ type: 'text', text: 'listado' }] },
      ],
      turn,
      0,
    );
    assert.equal(reminded[1].content.at(-1).text, agentLoop.planReminderText(10, 'revisar planta'));
    for (const text of agentLoop.reminderTexts()) {
      assert(!text.includes('{steps}') && !text.includes('{next}'), 'los avisos medidos no deben conservar plantillas');
    }
  },
  'allToolSpecs compone el catálogo real del puente más las herramientas locales': async () => {
    shared.deps = {
      bridge: async () => ({ tools: [TOOL('backend_lectura', 'conversion', 'Lectura del backend')] }),
      chord: { BACKGROUND_CONTEXT: {} },
    };
    shared.state = { harness: { snapshot: async () => ({}) } };
    try {
      const specs = await toolRegistry.allToolSpecs();
      const names = new Set(specs.map((spec) => spec.name));
      for (const expected of ['backend_lectura', 'tools_load', 'sessions_search', 'task_schedule']) {
        assert(names.has(expected), `falta ${expected} en el catálogo compuesto`);
      }
      assert(!names.has('subagent_run'), 'sin agentes guardados no debe haber delegación subagent_run');
      const estimate = await basePromptEstimate(specs, DEPS);
      assert(estimate.tokens > 0 && estimate.toolCount > 0, 'la estimación cubre el catálogo compuesto');
      assert.equal(estimate.toolSelection, 'default', 'el catálogo real supera MAX_DEFAULT_TOOLS');
    } finally {
      shared.deps = null;
      shared.state = null;
    }
  },
  'refreshTools registra el catálogo y mantiene las herramientas gated en ejecución secuencial': async () => {
    const approval = '(efecto: requiere aprobación del usuario): ejecuta backend_escritura';
    const gated = TOOL('backend_escritura', 'conversion', `Equipo · backend_escritura ${approval}`, true);
    const external = {
      ...TOOL('externa', 'agent', 'Servidor · externa (solo lectura): consulta'),
      mcp_server: 'server',
      mcp_tool: 'consulta',
    };
    const mismatched = TOOL('otro', 'otros', 'Equipo · otro (solo lectura): Inconsistente.', true);
    const originalSpecs = new Map(shared.toolSpecs);
    const installed = [];
    const pi = {
      ToolTask: Symbol('ToolTask'),
      CompactionTask: Symbol('CompactionTask'),
      GenerationTask: Symbol('GenerationTask'),
      defineTool: (tool) => tool,
      defineExtension: (extension) => extension,
      hook: (task, handlers) => ({ task, handlers }),
    };
    shared.deps = {
      bridge: async () => ({ tools: [gated, external, mismatched] }),
      chord: { BACKGROUND_CONTEXT: {} },
      pi,
    };
    shared.state = { harness: { snapshot: async () => ({}) }, registry: { install: (extension) => installed.push(extension) } };
    try {
      await agentLoop.refreshTools();
      assert.equal(installed.length, 1);
      const [{ tools, hooks }] = installed;
      assert.deepEqual(tools.map(({ name }) => name), [...shared.toolSpecs.keys()]);
      assert.equal(tools.find(({ name }) => name === gated.name).executionMode, 'sequential');
      assert.equal(tools.find(({ name }) => name === gated.name).description, 'Requiere aprobación. ejecuta backend_escritura');
      assert.equal(shared.toolSpecs.get(gated.name).description, gated.description);
      assert.equal(tools.find(({ name }) => name === external.name).description, external.description);
      const read = tools.find(({ name }) => name === 'web_read');
      assert.equal(read.description, `Solo lectura en navegador aislado. ${shared.toolSpecs.get(read.name).label}`);
      const specs = [...shared.toolSpecs.values()];
      const names = toolRegistry.defaultToolNames(specs);
      const definitions = tools
        .filter(({ name }) => names === null || names.includes(name))
        .map(({ name, description, parameters }) => ({ name, description, parameters }));
      const { estimateTextTokens } = await import('@earendil-works/pi-ai/utils/estimate');
      assert.equal((await basePromptEstimate(specs, DEPS)).tools, estimateTextTokens(JSON.stringify(definitions)));
      assert.equal(tools.find(({ name }) => name === mismatched.name).description, mismatched.description);
      const full = await basePromptEstimate([...shared.toolSpecs.values()], { ...DEPS, defaultToolNames: () => null });
      const declarations = tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
      assert.equal(full.tools, estimateTextTokens(JSON.stringify(declarations)));
      assert.deepEqual(hooks.map(({ task }) => task), [pi.ToolTask, pi.CompactionTask, pi.GenerationTask]);
      assert.equal(typeof hooks[0].handlers.beforeTool, 'function');
    } finally {
      shared.toolSpecs.clear();
      for (const [name, spec] of originalSpecs) shared.toolSpecs.set(name, spec);
      shared.deps = null;
      shared.state = null;
    }
  },
};

async function main() {
  let failed = false;
  for (const [name, run] of Object.entries(cases)) {
    try {
      await run();
      console.log(`[PASS] ${name}`);
    } catch (error) {
      failed = true;
      console.error(`[FAIL] ${name}`, error);
    }
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
