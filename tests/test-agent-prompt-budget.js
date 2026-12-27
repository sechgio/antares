'use strict';

const assert = require('node:assert/strict');

const { shared } = require('../electron/agent-shared');
const toolRegistry = require('../electron/agent-tool-registry');
const agentLoop = require('../electron/agent-loop');
const { basePromptEstimate, initialToolsForModel, suggestedWebTools, focusPdfTools } = require('../electron/agent-prompt-budget');
const { deliveryHint } = require('../electron/agent-turn-input');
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
  'web_find explícito evita enviar la página completa al abrir, con salida a la lectura original': async () => {
    const { focusReadTools } = require('../electron/agent-prompt-budget');
    const toolsAdded = ['tools_load', 'web_open', 'web_find'].map((name) => ({ name }));
    const system = { role: 'system', toolsAdded };
    const user = { role: 'user', content: 'Abre el navegador y busca el importe con web_find' };
    const page = { url: 'https://example.org', title: 'Facturas', text: 'contenido'.repeat(300), elements: ['43 button «Abrir»'] };
    const open = { role: 'toolResult', toolName: 'web_open', content: [{ type: 'text', text: JSON.stringify(page) }] };
    const messages = [system, user, open];
    const view = focusReadTools(messages);
    const result = JSON.parse(view[2].content[0].text);
    assert.equal(result.url, page.url);
    assert.equal(result.title, page.title);
    assert.equal(result.projection_truncated, true);
    assert.equal(result.elements, undefined);
    assert.equal(result.text, undefined);
    assert.match(result.note, /web_find/);
    assert.deepEqual(JSON.parse(open.content[0].text), page);
    for (const message of [{ ...open, isError: true }, { ...open, toolName: 'web_read' }, { ...open, content: [] }])
      assert.equal(focusReadTools([system, user, message])[2], message);
    assert.equal(focusReadTools([...messages, { role: 'user', content: 'Lee toda la página' }])[2], open);
  },
  'al pedir solo un dato visible la vista omite la referencia de interacción y conserva el estado': async () => {
    const { focusReadTools } = require('../electron/agent-prompt-budget');
    const system = { role: 'system', toolsAdded: [{ name: 'tools_load' }, { name: 'web_find' }] };
    const user = { role: 'user', content: 'Localiza con web_find el envío y devuelve solo la fecha' };
    const page = { visible_label: 'Entrega 18/08', matches: ['987654321 button «Entrega 18/08» (deshabilitado)'], match_format: 'ref interna' };
    const found = { role: 'toolResult', toolName: 'web_find', content: [{ type: 'text', text: JSON.stringify(page) }] };
    const input = [system, user, found];
    const result = JSON.parse(focusReadTools(input)[2].content[0].text);
    assert.deepEqual(result.matches, ['button «Entrega 18/08» (deshabilitado)']);
    assert.equal(result.visible_label, page.visible_label);
    assert.equal(result.match_format, undefined);
    assert.deepEqual(JSON.parse(found.content[0].text), page);
    for (const content of ['Devuelve solo la referencia de web_find', 'Dime solo el identificador interno de web_find',
      'Busca con web_find el envío', 'Busca con web_find y pulsa el botón']) {
      assert.equal(focusReadTools([system, { ...user, content }, found])[2], found);
    }
    const many = { ...found, content: [{ type: 'text', text: JSON.stringify({ matches: ['1 a', '2 b'] }) }] };
    assert.equal(focusReadTools([system, user, many])[2], many);
  },
  'una búsqueda lista para usar orienta al dato visible sin pedir cargar herramientas otra vez': async () => {
    const tools = [{ name: 'web_open' }, { name: 'web_find' }];
    const text = 'Abre la web en el navegador y localiza con web_find el número de seguimiento';
    const hint = deliveryHint(text, tools);
    assert.match(hint, /visible_label/);
    assert.match(hint, /web_find/);
    assert.match(hint, /sin repetir/);
    assert.equal(deliveryHint(text, tools.slice(0, 1)), '');
    assert.equal(deliveryHint('No uses web_find', tools), '');
    assert.equal(deliveryHint('Localiza con web_find y guarda los resultados', tools), '');
    assert.equal(deliveryHint('Lee el archivo', tools), '');
  },
  'una consulta puntual conserva el catálogo recuperable y omite definiciones ajenas solo durante la lectura': async () => {
    const { focusReadTools } = require('../electron/agent-prompt-budget');
    const names = (list) => list.map((name) => ({ name }));
    const system = { role: 'system', sections: { instructions: 'Permisos' },
      toolsAdded: names(['tools_load', 'ask_user', 'fs_write', 'shell_run', 'task_plan', 'skills_read']) };
    const extra = { role: 'system', toolsAdded: names(['web_open', 'web_find']) };
    const user = { role: 'user', content: 'Abre inventario.html en el navegador. Busca con web_find la fecha de entrega.' };
    const input = [system, extra, user];
    const view = focusReadTools(input);
    assert.deepEqual(view[0].toolsAdded, names(['tools_load', 'ask_user', 'task_plan', 'skills_read']));
    assert.equal(view[0].sections, system.sections);
    assert.equal(view[1], extra);
    assert.equal(system.toolsAdded.length, 6);
    const tool = (name) => ({ role: 'assistant', content: [{ type: 'toolCall', name }] });
    assert.deepEqual(focusReadTools([...input, tool('web_open')])[0], view[0]);
    const load = (args) => ({ role: 'assistant', content: [{ type: 'toolCall', name: 'tools_load', arguments: args }] });
    const loaded = [...input, load({ names: ['web_find', 'web_open'] }), tool('web_open'), tool('web_find')];
    assert.deepEqual(focusReadTools(loaded)[0], view[0]);
    const review = { role: 'user', content: [{ type: 'text', text: shared.CHECK_MARKER + ' Revisa la respuesta' }] };
    const checked = focusReadTools([...loaded, review]);
    assert.deepEqual(checked[0], view[0]);
    assert.equal(checked.at(-1), review);
    for (const list of [
      [...input, load({ names: ['web_read', 'web_find'] })], [...input, load({ query: 'navegador' })],
      [...input, load({ names: [] })], [...loaded, review, { role: 'user', content: 'Otro encargo' }],
      [...input, tool('tools_load')], [...input, tool('fs_write')], [...input, { role: 'user', content: 'Ahora guarda un archivo' }],
      [...input, { role: 'system', toolsRemoved: names(['web_open']) }],
      [system, user], [{ ...system, toolsAdded: system.toolsAdded.slice(1) }, extra, user],
      [system, extra, { role: 'user', content: 'Busca con web_find y edita la factura' }],
      [system, extra, { role: 'user', content: 'No uses web_find' }],
    ]) assert.equal(focusReadTools(list), list);
    const windows = [system, { role: 'system', toolsAdded: names(['cua_list_windows', 'cua_window_state']) },
      { role: 'user', content: 'Lista las ventanas abiertas de Windows' }];
    assert.deepEqual(focusReadTools(windows)[0], view[0]);
  },
  'anticipa consultas de Windows sin anticipar acciones ni eludir el catálogo': async () => {
    const names = ['cua_list_windows', 'cua_window_state'];
    const tools = [...names, 'cua_click'].map((name) => TOOL(name, 'computer'));
    const specs = new Map(fixtureSpecs({ extraCore: tools }).map((tool) => [tool.name, tool]));
    const enabled = [specs.get('tools_load')];
    const check = (text, workingWindow = 64000) => suggestedWebTools(text, enabled, specs, { workingWindow });
    assert.deepEqual(await check('Mira la ventana activa en Windows'), names);
    assert.deepEqual(await check('Lista las ventanas abiertas del escritorio'), names);
    const task = 'Lee el campo Estado en la ventana de Windows sin pulsar botones';
    assert.deepEqual(await check(task), names);
    assert.match(deliveryHint(task, tools), /query/);
    assert.equal(deliveryHint(task, []), '');
    assert.equal(deliveryHint('No leas la ventana de Windows', tools), '');
    assert.deepEqual(await check('Sin pulsar botones, no uses cua_window_state'), []);
    assert.deepEqual(await check('Usa cua_window_state y cua_click'), ['cua_window_state']);
    assert.deepEqual(await check('No uses cua_window_state'), []);
    assert.deepEqual(await check('Sin usar el escritorio, revisa el PDF'), []);
    assert.deepEqual(await check('Explica qué son las ventanas de Windows'), []);
    assert.deepEqual(await check('Mira la ventana en Windows', 4096), []);
    enabled.pop();
    assert.deepEqual(await check('Mira la ventana en Windows'), []);
  },
  'anticipa solo lectura web disponible si hay espacio y está permitido descubrir herramientas': async () => {
    const tools = ['web_open', 'web_read', 'web_find', 'web_click'].map((name) => TOOL(name, 'computer'));
    const specs = new Map(fixtureSpecs({ extraCore: tools }).map((tool) => [tool.name, tool]));
    const enabled = [specs.get('tools_load'), specs.get('fs_read')];
    const model = { workingWindow: 64000, maxTokens: 4096 };
    const check = (text) => suggestedWebTools(text, enabled, specs, model);
    assert.deepEqual(await check('Lee la web de la empresa'), ['web_open', 'web_read']);
    assert.deepEqual(await check('Abre el informe en el navegador integrado. Usa web_find.'), ['web_open', 'web_find']);
    assert.deepEqual(await check('Localiza la factura con web_find en esta página'), ['web_find']);
    assert.deepEqual(await check('No uses web_find ni web_click'), []);
    assert.deepEqual(await check('No abras el navegador integrado. Usa web_find en la página actual'), ['web_find']);
    assert.deepEqual(await check('No abras ni busques con web_find'), []);
    assert.deepEqual(await check('Necesito que consultes la web después'), ['web_open', 'web_read']);
    assert.deepEqual(await check('No habilites web_open ni web_read'), []);
    assert.deepEqual(await check('No consultes la web'), []);
    assert.deepEqual(await check('No investigues en internet'), []);
    assert.deepEqual(await check('No cargues las herramientas web_open y web_read'), []);
    assert.deepEqual(await check('Abre https://example.org'), ['web_open', 'web_read']);
    assert.deepEqual(await check('Carga web_read y web_click'), ['web_read']);
    assert.deepEqual(await check('Lee el PDF sin usar la web'), []);
    assert.deepEqual(await check('Redacta el informe'), []);
    assert.deepEqual(await suggestedWebTools('web_read', [], specs, model), []);
    assert.deepEqual(await suggestedWebTools('web_read', enabled, specs, { workingWindow: 4096 }), []);
    enabled.push(specs.get('web_read'));
    specs.delete('web_open');
    assert.deepEqual(await check('web_read y web_open'), []);
  },
  'las lecturas consecutivas reutilizan el catálogo hasta que cambia el encargo': async () => {
    const toolsAdded = ['fs_read', 'tools_load', 'shell_run', 'fs_list', 'fs_edit'].map((name) => ({ name }));
    const system = { role: 'system', toolsAdded };
    const ask = (content) => ({ role: 'user', content });
    const start = [system, ask('Lee el PDF y dime el total')];
    const expected = focusPdfTools(start)[0].toolsAdded;
    assert.deepEqual(expected.map((tool) => tool.name), ['fs_read', 'tools_load', 'fs_list']);
    const model = { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', workingWindow: 256000, baseUrl: 'https://api.river.ai/v1' };
    assert.equal(focusPdfTools(start, model), start);
    for (const change of [{ workingWindow: 8192 }, { baseUrl: 'https://api.river.ai.example' }, { id: 'zai-org/GLM-5.3-Flash' }]) {
      assert.deepEqual(focusPdfTools(start, { ...model, ...change })[0].toolsAdded, expected);
    }
    const read = { role: 'assistant', content: [{ type: 'toolCall', name: 'fs_read' }] };
    for (const text of ['Indica el periodo del PDF', 'Lee datos.txt', 'Revisa notas.md', 'Read output.log']) {
      const next = ask(text);
      assert.deepEqual(focusPdfTools([system, next])[0].toolsAdded, expected);
      assert.deepEqual(focusPdfTools([...start, read, next])[0].toolsAdded, expected);
    }
    for (const text of ['Lee notas.md y edita la fecha', 'Lee el PDF y ejecuta el script',
      'Lee datos.txt y consulta la web', 'No leas datos.txt', 'Revisa datos.xlsx', 'Lee el PDF con @archivos']) {
      const messages = [...start, read, ask(text), ask('Lee datos.txt')];
      assert.equal(focusPdfTools(messages), messages);
    }
    const loaded = [...start, { role: 'assistant', content: [{ type: 'toolCall', name: 'tools_load' }] }, ask('Lee datos.txt')];
    assert.equal(focusPdfTools(loaded), loaded);
    assert.equal(system.toolsAdded, toolsAdded);
  },
  'la vista de lectura de PDF conserva el original, la salida al catálogo y los cambios de tarea': async () => {
    const tools = ['tools_load', 'fs_list', 'fs_read', 'file_read', 'ask_user', 'shell_run'].map((name) => ({ name }));
    const system = { role: 'system', toolsAdded: tools };
    const user = { role: 'user', content: 'Lee el PDF e indica el periodo' };
    const start = [system, user];
    const focus = focusPdfTools(start);
    assert.deepEqual(focus[0].toolsAdded, tools.slice(0, -1));
    assert.equal(system.toolsAdded.length, 6);
    const read = { role: 'assistant', content: [{ type: 'toolCall', name: 'fs_read' }] };
    assert.deepEqual(focusPdfTools([...start, read])[0].toolsAdded, focus[0].toolsAdded);
    const load = { role: 'assistant', content: [{ type: 'toolCall', name: 'tools_load' }] };
    for (const messages of [
      [...start, load], [...start, { role: 'user', content: 'Siguiente encargo' }],
      [...start, { ...system, toolsRemoved: [{ name: 'fs_read' }] }],
      [{ ...system, toolsAdded: tools.slice(1) }, user],
      [system, { role: 'user', content: 'Lee el PDF y genera un informe' }],
      [system, { role: 'user', content: 'No leas el PDF, dime cómo hacerlo' }],
      [system, { role: 'user', content: [{ type: 'text', text: shared.CONTEXT_MARKER + '\nLee el PDF' }] }],
    ]) assert.equal(focusPdfTools(messages), messages);
    assert.match(deliveryHint(user.content, tools), /sin abrir el archivo de nuevo/);
    assert.equal(deliveryHint(user.content, []), '');
    assert.match(deliveryHint('Devuelve exactamente el formato indicado', []), /correcciones del usuario/);
    assert.match(deliveryHint('Borrador de informe en el chat', []), /salvo petición expresa/);
    assert.equal(deliveryHint('Hola', tools), '');
  },
  'una lectura local simple usa herramientas de archivos sin reconducir un pedido de terminal': async () => {
    const tools = ['fs_read', 'fs_list', 'tools_load', 'shell_run'].map((name) => ({ name }));
    for (const prompt of ['Lee notas_del_dia.txt', 'Indica el total de datos.json', 'Revisa resultados.csv']) {
      assert.match(deliveryHint(prompt, tools), /Usa fs_read directamente/);
    }
    assert.match(deliveryHint('Dime el total del archivo adjunto', tools, true), /Usa fs_read directamente/);
    assert.equal(deliveryHint('Dime el total del archivo', tools), '');
    assert.match(deliveryHint('Enumera los archivos de la carpeta', tools), /Usa fs_list directamente/);
    assert.match(deliveryHint('Lee datos.txt', tools.slice(2)), /Carga fs_read con tools_load por nombre/);
    assert.equal(deliveryHint('Lee datos.txt', tools.slice(3)), '');
    for (const prompt of ['Lee datos.txt con PowerShell', 'Lee datos.txt con cat', 'Lee datos.txt con shell_run',
      'Lee datos.txt y guarda una copia', 'No me leas datos.txt', 'No me listes los archivos de la carpeta']) {
      assert.equal(deliveryHint(prompt, tools), '');
    }
  },
  'las herramientas de interfaz se difieren solo cuando se pueden recuperar': async () => {
    const ui = ['desktop_click', 'cua_list_apps', 'computer_use_action', 'web_open'];
    const specs = fixtureSpecs({ extraCore: ui.map((name) => TOOL(name, 'computer')) });
    const names = await initialToolsForModel(null, specs, {});
    assert(names.includes('tools_load') && ui.every((name) => !names.includes(name)));
    assert.deepEqual(await initialToolsForModel({ tools: ui }, specs, {}), ui);
    const fixed = await initialToolsForModel({ tools_deny: ['tools_load', 'web_open'] }, specs, {});
    assert(fixed.includes('desktop_click') && !fixed.includes('web_open') && !fixed.includes('tools_load'));
  },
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
