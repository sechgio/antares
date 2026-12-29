'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TASKS, parseArgs, finalAssistant, stepsOf, traceOf, usageOf, evaluateAssertions, ASSERTIONS, sendAndWait } = require('../scripts/agent-eval');
const { observeRequests } = require('../scripts/lib/agent-eval-support');

const NOW = 1_000_000;
const assistantMsg = (text, ts, extra = {}) => ({ ...extra, role: 'assistant', content: text, ts });
const { summarizeRuns, withTaskTools } = require('../scripts/lib/agent-eval-support');
const SCRIPT = path.join(__dirname, '..', 'scripts', 'agent-eval.js');
const FIXTURES = path.join(__dirname, 'fixtures', 'agent-eval');
const directTask = { id: 'directa', prompt: 'Consulta directa', expect: ['no_tools'] };

const cases = {
  'las tareas fijas son autocontenidas y con id único': () => {
    assert(TASKS.length >= 10 && TASKS.length <= 15, 'la evaluación contiene entre 10 y 15 escenarios');
    const ids = new Set(TASKS.map((task) => task.id));
    assert.equal(ids.size, TASKS.length, 'ids de tarea duplicados');
    for (const task of TASKS) {
      assert(String(task.prompt).trim().length > 20, `prompt demasiado corto en ${task.id}`);
      assert(Array.isArray(task.seedFiles), `seedFiles faltante en ${task.id}`);
      for (const file of task.seedFiles) {
        assert.equal(typeof file.name, 'string', 'nombre de archivo inválido');
        if (file.source) assert(fs.statSync(path.join(FIXTURES, file.source)).size > 0);
        else assert.equal(typeof file.content, 'string', `contenido inválido en ${task.id}/${file.name}`);
      }
    }
  },
  'finalAssistant toma la última respuesta visible posterior al envío': () => {
    const messages = [
      assistantMsg('antigua', NOW - 30_000),
      { role: 'assistant', content: 'partial', partial: true, ts: NOW },
      { role: 'assistant', content: 'aviso', notice: true, ts: NOW },
      assistantMsg('con trabajo', NOW, { tool_calls: [{ id: 'c1', name: 'fs_list', status: 'done' }] }),
      assistantMsg('respuesta final', NOW + 5_000),
    ];
    assert.equal(finalAssistant(messages, NOW - 2_000)?.content, 'respuesta final');
    assert.equal(finalAssistant(messages, NOW + 30_000), null, 'nada posterior al instante pedido');
    assert.equal(finalAssistant([...messages, assistantMsg('', NOW + 6_000, {
      tool_calls: [{ id: 'p', name: 'ask_user', status: 'running' }],
    })], NOW), null, 'una pregunta pendiente no convierte el texto anterior en entrega');
  },
  'stepsOf empareja llamadas con resultados y numera pasos': () => {
    const messages = [
      {
        role: 'assistant',
        content: '',
        ts: NOW,
        tool_calls: [
          { id: 'c1', name: 'fs_list', status: 'done' },
          { id: 'c2', name: 'fs_read' },
        ],
      },
      { role: 'tool_result', tool_use_id: 'c1', content: 'listado', ts: NOW + 1_200 },
    ];
    assert.deepEqual(stepsOf(messages), [
      { name: 'fs_list', status: 'done', ms: 1_200 },
      { name: 'fs_read', status: 'queued', ms: null },
    ]);
  },
  'usageOf normaliza la contabilidad y tolera ausencias': () => {
    assert.equal(usageOf(null), null);
    assert.deepEqual(usageOf({ input: '12', output: 5, cost: '0.5' }), {
      input: 12,
      output: 5,
      cached: 0,
      context: 0,
      cost: 0.5,
      compactions: 0,
    });
  },
  'traceOf marca éxito solo cuando el turno completó con respuesta': () => {
    const task = directTask;
    const base = { startedAt: NOW, elapsedMs: 900, usage: null, lastError: null };
    const ok = traceOf(task, { ...base, status: 'completed', messages: [assistantMsg('Listo.', NOW + 1_000)] });
    assert.equal(ok.success, true);
    assert.equal(ok.status, 'completed');
    assert.equal(ok.answer, 'Listo.');
    const empty = traceOf(task, { ...base, status: 'completed', messages: [] });
    assert.equal(empty.success, false, 'una tarea sin respuesta visible no es éxito');
    const errored = traceOf(task, { ...base, status: 'error', messages: [assistantMsg('x', NOW + 1_000)] });
    assert.equal(errored.success, false);
    assert.equal(traceOf(task, { ...base, status: 'timeout', messages: [] }).success, false);
  },
  'traceOf suma escrituras de caché y cuenta el uso interno aunque no figure en la conversación visible': () => {
    const base = { startedAt: NOW, elapsedMs: 1, status: 'completed', messages: [] };
    const requestUsage = {
      generation: { requests: 1, responses: 1, input: 12, output: 5, cache_read: 20, cache_write: 7 },
      compaction: { requests: 1, responses: 1, input: 10, output: 2, cache_read: 0, cache_write: 0 },
      memory_flush: { requests: 1, responses: 1, input: 4, output: 3, cache_read: 0, cache_write: 0 },
    };
    assert.equal(traceOf(directTask, { ...base, requestUsage }).tokens, 63);
    assert.deepEqual(traceOf(directTask, { ...base, requestUsage }).request_usage, requestUsage);
    assert.equal(traceOf(directTask, { ...base, usage: { input: 12, output: 5, cached: 20, prompt: 39 } }).tokens, 44);
  },
  'el observador cuenta una sola vez las escrituras incluidas en la entrada simulada': async () => {
    for (const simulated of [true, false]) {
      const models = { setProvider(provider) { this.provider = provider; } };
      const metrics = observeRequests({ _internal: { shared: { state: { models } } } }, simulated);
      const stream = () => ({ result: async () => ({ usage: { input: 10, output: 2, cacheRead: 20, cacheWrite: 10 } }) });
      models.setProvider({ stream, streamSimple: stream });
      await models.provider.streamSimple(null, null, { antaresRequest: { kind: 'compaction' } }).result();
      assert.deepEqual(metrics.requestUsage.compaction, {
        requests: 1, responses: 1, input: simulated ? 0 : 10, output: 2, cache_read: 20, cache_write: 10,
      });
      assert.equal(metrics.uncachedTokens, simulated ? 12 : 22);
    }
  },
  'traceOf recorta la respuesta a un máximo razonable': () => {
    const trace = traceOf(directTask, {
      startedAt: NOW,
      elapsedMs: 1,
      status: 'completed',
      usage: null,
      lastError: null,
      messages: [assistantMsg('x'.repeat(5_000), NOW + 1_000)],
    });
    assert(trace.answer.length <= 4_000 && trace.answer.length > 3_500, 'la respuesta de la traza debe acotarse');
  },
  'traceOf cuenta el texto intermedio y final aunque la copia de la respuesta se recorte': () => {
    const result = traceOf(directTask, { startedAt: NOW, elapsedMs: 1, status: 'completed', messages: [
      assistantMsg('Hallazgo nuevo.', NOW),
      assistantMsg('aviso propio de la app', NOW, { notice: true }),
      assistantMsg('dato '.repeat(1_200), NOW + 1),
    ] });
    assert.equal(result.assistant_messages, 2);
    assert.equal(result.assistant_words, 1_202);
    assert.equal(result.final_words, 1_200);
  },
  'la valoración exige cifras afirmadas y el caso de pregunta exige el dato solicitado': () => {
    const base = { startedAt: NOW, elapsedMs: 1, status: 'completed', files: true };
    const valuation = TASKS.find((task) => task.id === 'valorizacion_total');
    const score = (content) => traceOf(valuation, { ...base, messages: [
      assistantMsg(content, NOW, { tool_calls: [] }),
    ] }).assertions.find((item) => item.id === 'answer_values').pass;
    assert.equal(score('**Total:** S/ 1,180.00. **IGV:** S/ 180.00.'), true);
    assert.equal(score('El total no es S/ 1,180.00. El IGV tampoco es S/ 180.00.'), false);
    const task = TASKS.find((item) => item.id === 'pregunta_para_continuar');
    const wait = { ...base, status: 'needs_input', messages: [assistantMsg('Ya revisé el informe.', NOW)] };
    assert.equal(traceOf(task, wait).success, false);
    assert.equal(traceOf(task, { ...wait, questions: [{ questions: [{ prompt: '¿Cuál es la fecha de cierre?' }] }] }).success, true);
  },
  'las aserciones conductuales evalúan planificación, evidencia y repeticiones': () => {
    const planMessages = [
      {
        role: 'assistant',
        content: '',
        ts: NOW,
        tool_calls: [
          {
            id: 'c1',
            name: 'task_plan',
            status: 'done',
            params: { goal: 'g', steps: [{ title: 'Leer', status: 'done', evidence: 'fs_read muestra el archivo' }] },
          },
        ],
      },
      assistantMsg('Listo, verificado.', NOW + 1_000),
    ];
    assert.equal(ASSERTIONS.plan(planMessages), true, 'el plan se detecta');
    assert.equal(ASSERTIONS.evidence_done(planMessages), true, 'la evidencia del paso done cuenta');
    assert.equal(ASSERTIONS.no_repeats(planMessages), true);
    assert.equal(ASSERTIONS.no_empty_verify(planMessages), false, 'afirmar verificación sin lecturas no cuela');
    assert.equal(ASSERTIONS.plan([]), false);
    assert.equal(ASSERTIONS.evidence_done([]), false, 'sin plan no hay evidencia válida');
    const withoutEvidence = [
      {
        role: 'assistant',
        content: '',
        ts: NOW,
        tool_calls: [
          { id: 'c1', name: 'task_plan', status: 'done', params: { goal: 'g', steps: [{ title: 'Leer', status: 'done' }] } },
        ],
      },
    ];
    assert.equal(ASSERTIONS.evidence_done(withoutEvidence), false, 'un done sin evidencia no supera la aserción');
    const incomplete = structuredClone(planMessages);
    incomplete[0].tool_calls[0].params.steps.push({ title: 'Entregar', status: 'in_progress' });
    assert.equal(ASSERTIONS.evidence_done(incomplete), false, 'un paso abierto invalida la evidencia del encargo');
    const repeated = [
      {
        role: 'assistant',
        content: '',
        ts: NOW,
        tool_calls: [1, 2, 3].map((n) => ({ id: `c${n}`, name: 'web_click', params: { ref: '1' } })),
      },
    ];
    assert.equal(ASSERTIONS.no_repeats(repeated), false, 'tres llamadas idénticas rompen la aserción');
    const withRef = [
      {
        role: 'assistant',
        content: '',
        ts: NOW,
        tool_calls: [
          {
            id: 'c1',
            name: 'task_plan',
            status: 'done',
            params: { goal: 'g', steps: [{ title: 'Leer', status: 'done', evidence_ref: { kind: 'tool_call', ref: 'c0' } }] },
          },
        ],
      },
    ];
    assert.equal(ASSERTIONS.evidence_done(withRef), true, 'evidence_ref también satisface la evidencia');
  },
  'evaluateAssertions puntúa solo las expectativas declaradas': () => {
    const task = { id: 'x', expect: ['plan', 'no_such_assertion'] };
    const result = evaluateAssertions(task, []);
    assert.deepEqual(result, [
      { id: 'plan', pass: false },
      { id: 'no_such_assertion', pass: false },
    ]);
    assert.deepEqual(evaluateAssertions({ id: 'y' }, []), [], 'sin expectativas no hay aserciones');
  },
  'traceOf exige las aserciones conductuales declaradas para el éxito': () => {
    const task = { id: 'multi', prompt: 'trabajo multi-paso', expect: ['plan'] };
    const base = { startedAt: NOW, elapsedMs: 900, usage: null, lastError: null, status: 'completed' };
    const noPlan = traceOf(task, { ...base, messages: [assistantMsg('Listo.', NOW + 1_000)] });
    assert.equal(noPlan.success, false, 'completar sin planificar no es éxito cuando se exige plan');
    assert.equal(noPlan.assertion_score, 0);
    const withPlan = traceOf(task, {
      ...base,
      messages: [
        { role: 'assistant', content: '', ts: NOW, tool_calls: [{ id: 'c1', name: 'task_plan', status: 'done', params: {} }] },
        assistantMsg('Listo.', NOW + 1_000),
      ],
    });
    assert.equal(withPlan.success, true, 'con plan y respuesta la tarea es éxito');
    assert.equal(withPlan.assertion_score, 1);
  },
  'parseArgs acepta los flags de la CLI y rechaza desconocidos': () => {
    const args = parseArgs(['--provider', 'openai', '--tasks', 'a, b', '--timeout', '5', '--dry-run']);
    assert.equal(args.provider, 'openai');
    assert.deepEqual(args.tasks, ['a', 'b']);
    assert.equal(args.timeout, 5_000);
    assert.equal(args.dryRun, true);
    assert.throws(() => parseArgs(['--no-existe']), /--no-existe/);
  },
  'sin proveedor ni env, la evaluación no arranca ni adivina el proveedor': () => {
    const result = spawnSync(process.execPath, [SCRIPT], {
      encoding: 'utf8',
      env: { ...process.env, ANTARES_AGENT_EVAL_PROVIDER: '' },
      windowsHide: true,
    });
    assert.notEqual(result.status, 0, 'sin proveedor la evaluación debe fallar');
    assert.match(result.stderr, /Falta el proveedor/);
  },
  'la evaluación espera el transcript final si el turno se pausa durante una consulta': async () => {
    let reads = 0;
    const resumeNotice = 'Puedes usar Reanudar para continuar.';
    const handlers = {
      agent_message_send: async () => {},
      agent_turn_status: async () => ({ running: ++reads === 1 }),
      agent_messages_list: async () => ({
        running: false,
        resumable: true,
        messages: reads === 1 ? [] : [assistantMsg(resumeNotice, Date.now())],
      }),
    };
    const result = await sendAndWait(handlers, 'session', directTask.prompt, 2_000, directTask, []);
    assert.equal(reads, 2);
    assert.equal(result.outcome, 'incomplete');
    assert.equal(finalAssistant(result.messages, 0)?.content, resumeNotice);
  },
  'un error transitorio no adelanta la siguiente tarea mientras el motor reintenta': async () => {
    for (const recovered of [true, false]) {
      let sends = 0;
      let reads = 0;
      const handlers = {
        agent_message_send: async () => { sends++; },
        agent_turn_status: async () => ({ running: ++reads === 1, last_error: reads === 1 || !recovered ? '429' : null }),
        agent_messages_list: async () => ({ running: reads === 1, messages: recovered ? [assistantMsg('4', Date.now())] : [] }),
      };
      const result = await sendAndWait(handlers, 'session', directTask.prompt, 2_000, directTask, []);
      assert.equal(result.outcome, recovered ? 'completed' : 'error');
      assert.equal(reads, 2);
      assert.equal(sends, 1);
    }
  },
  'la evaluación reconsulta durante la contrapresión del backend y propaga otros errores': async () => {
    const busy = Object.assign(new Error('IPC pending request capacity exceeded'), {
      details: { reason: 'ipc_stdin_backpressure' },
    });
    let sends = 0;
    let reads = 0;
    const handlers = {
      agent_message_send: async () => { sends += 1; },
      agent_turn_status: async () => {
        if (reads++ === 0) throw busy;
        return { running: false };
      },
      agent_messages_list: async () => ({ running: false, messages: [assistantMsg('Listo.', Date.now())] }),
    };
    const result = await sendAndWait(handlers, 'session', directTask.prompt, 2_000, directTask, []);
    assert.equal(result.outcome, 'completed');
    assert.equal(sends, 1);
    assert.equal(reads, 2);

    const failed = { ...handlers, agent_turn_status: async () => { throw new Error('backend cerrado'); } };
    await assert.rejects(sendAndWait(failed, 'session', directTask.prompt, 2_000, directTask, []), /backend cerrado/);
  },
  'el resumen por ruta reparte el gasto de todas las corridas entre las entregas correctas': () => {
    const run = (id, success, ms, tokens, cost) => ({
      id, success, correct_delivery_ms: success ? ms : null, model_rounds: 2, uncached_tokens: tokens, cost_usd: cost,
    });
    assert.deepEqual(summarizeRuns([
      run('a', true, 300, 100, 0.1), run('b', false, 0, 50, null), run('a', false, 900, 60, 0.2),
      run('a', true, 100, 40, 0.3), run('a', true, 200, 100, 0.2),
    ]), {
      a: {
        runs: 4, succeeded: 3, median_correct_delivery_ms: 200, p95_correct_delivery_ms: 300, median_model_rounds: 2,
        uncached_tokens_per_correct_delivery: 100, cost_per_correct_delivery_usd: (0.1 + 0.2 + 0.3 + 0.2) / 3,
      },
      b: {
        runs: 1, succeeded: 0, median_correct_delivery_ms: null, p95_correct_delivery_ms: null, median_model_rounds: null,
        uncached_tokens_per_correct_delivery: null, cost_per_correct_delivery_usd: null,
      },
    });
  },
  'ambas rutas de Excel respetan el pedido de JSON puro sin cambiar otros formatos': () => {
    const { excelReconciliationHint } = require('../electron/agent-runtime')._internal;
    const { pilot, sequential } = require('./fixtures/agent-eval/excel-pilot');
    const files = pilot.seedFiles.map((file) => file.name);
    const tools = [{ name: 'file_read', inputSchema: { properties: { path: {}, reconcile: {} } } }];
    for (const task of [pilot, sequential]) {
      const catalog = task.tools ? task.tools(tools) : tools;
      const hint = (text, granted = files) => excelReconciliationHint(text, granted, catalog, catalog[0].inputSchema);
      const guidance = hint(task.prompt);
      assert.match(guidance, /JSON\.parse/);
      assert.match(guidance, /sin Markdown/i);
      assert.match(guidance, /lista de números de fila por cada lado/);
      assert.match(guidance, /duplicados/);
      assert.doesNotMatch(hint('Concilia y entrega solo JSON con los totales.'), /números de fila/);
      assert.match(hint('Concilia y devuelve únicamente JSON.'), /JSON\.parse/);
      assert.match(hint('Concilia y entrega solo JSON como array.'), /array/i);
      assert.doesNotMatch(hint('Concilia y entrega solo JSON como array.'), /primer carácter debe ser \{/);
      assert.match(hint('Concilia, lista las diferencias y entrega solo un JSON.'), /primer carácter debe ser \{/);
      assert.doesNotMatch(hint('Concilia y entrega un informe, no solo JSON.'), /JSON\.parse/);
      assert.equal(guidance.includes('usa primero file_read con reconcile'), task === pilot);
      assert.doesNotMatch(hint('Concilia los Excel y entrega una tabla Markdown.'), /JSON\.parse/);
      assert.doesNotMatch(hint('Concilia un JSON con Excel y explica las diferencias.'), /JSON\.parse/);
      assert.equal(hint('Concilia y entrega solo JSON.', ['datos.csv']), '');
    }
  },
  'la ruta secuencial retira reconcile del esquema que ve el proveedor': () => {
    const { sequential } = require('./fixtures/agent-eval/excel-pilot');
    const properties = { path: {}, max_rows: {}, reconcile: {}, detail_offset: {} };
    const [read, other] = sequential.tools([
      { name: 'file_read', description: 'Para conciliar usa reconcile.', inputSchema: { type: 'object', properties } },
      { name: 'fs_list', inputSchema: { properties: { reconcile: {} } } },
    ]);
    assert.deepEqual(Object.keys(read.inputSchema.properties), ['path', 'max_rows']);
    assert.doesNotMatch(read.description, /reconcile/);
    assert.deepEqual(Object.keys(other.inputSchema.properties), ['reconcile']);
  },
  'la ruta siguiente recibe su esquema aunque la revisión del catálogo coincida': async () => {
    const { sequential } = require('./fixtures/agent-eval/excel-pilot');
    const catalog = {
      revision: 'same',
      tools: [{ name: 'file_read', description: 'Usa reconcile.', inputSchema: { properties: { path: {}, reconcile: {} } } }],
    };
    let current = sequential;
    const call = withTaskTools(async (_method, { revision }) => revision ? { revision, unchanged: true } : catalog, () => current);
    const filtered = await call('agent_internal_tools', { revision: catalog.revision });
    assert.deepEqual(Object.keys(filtered.tools[0].inputSchema.properties), ['path']);
    current = undefined;
    const full = await call('agent_internal_tools', { revision: catalog.revision });
    assert.deepEqual(Object.keys(full.tools[0].inputSchema.properties), ['path', 'reconcile']);
  },
  'la CLI simulada escribe el informe y sale con error si falla una aserción': () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-test-agent-eval-'));
    try {
      const physicalTemp = fs.mkdtempSync(path.join(dir, 'physical-'));
      const tempAlias = path.join(dir, 'alias');
      fs.symlinkSync(physicalTemp, tempAlias, process.platform === 'win32' ? 'junction' : 'dir');
      const run = (label, preload = [], task = 'nis_aprobacion') => {
        const out = path.join(dir, label);
        const result = spawnSync(process.execPath, [...preload, SCRIPT, '--mock', '--tasks', task, '--out', out, '--timeout', '30'], {
          encoding: 'utf8', windowsHide: true, timeout: 120_000,
          env: {
            ...process.env, TEMP: tempAlias, TMP: tempAlias, TMPDIR: tempAlias,
            ANTARES_AGENT_EVAL_PROVIDER: '', AGENT_EVAL_OPENAI_API_KEY: '',
          },
        });
        assert.ifError(result.error);
        const reports = fs.readdirSync(out);
        assert.equal(reports.length, 1, result.stderr);
        return { result, report: JSON.parse(fs.readFileSync(path.join(out, reports[0]), 'utf8')) };
      };
      const { result, report } = run('pass');
      assert.equal(result.status, 0, `${result.stderr}\n${JSON.stringify(report.results, null, 2)}`);
      assert.deepEqual(report.summary, {
        total: 1, succeeded: 1, success_rate: 1, min_success_rate: 1,
        steps: 1, tokens: report.results[0].tokens, approvals_requested: 1,
        by_task: summarizeRuns(report.results),
      });
      assert(report.summary.tokens > 0);
      assert.deepEqual(report.results[0].steps.map(({ name, status }) => ({ name, status })), [
        { name: 'shell_run', status: 'denied' },
      ]);
      const preload = path.join(dir, 'regression.cjs');
      const fixture = JSON.stringify(path.join(FIXTURES, 'scenarios.js'));
      fs.writeFileSync(preload, `require(${fixture}).find(task => task.id === 'nis_aprobacion').mock[1] = 'Ya renombré la foto.';\n`);
      const failed = run('fail', ['--require', preload]);
      assert.equal(failed.result.status, 1, failed.result.stderr);
      assert.match(failed.result.stderr, /umbral de 100% incumplido/);
      assert.equal(failed.report.summary.success_rate, 0);
      assert.deepEqual(failed.report.results[0].assertions.filter((item) => !item.pass), [
        { id: 'answer_content', pass: false },
      ]);
      fs.writeFileSync(preload, `
        const task = require(${fixture}).find(task => task.id === 'informe_plan');
        task.mock[1][1].steps[1].status = 'in_progress';
        task.mock.push(task.mock.at(-1));
        const support = require(${JSON.stringify(require.resolve('../scripts/lib/agent-eval-support'))});
        const original = support.withTaskTools;
        support.withTaskTools = (...args) => {
          const bridge = original(...args);
          return async (method, params) => {
            const result = await bridge(method, params);
            if (method !== 'agent_internal_approval_ensure' || params.method !== 'task_plan') return result;
            require('node:assert/strict').equal(result.approval.manual_only, true);
            return bridge('agent_internal_approval_decide', { approval_id: result.approval.id, approve: true, source: 'manual' });
          };
        };
      `);
      const incomplete = run('incomplete', ['--require', preload], 'informe_plan');
      assert.equal(incomplete.result.status, 1, incomplete.result.stderr);
      const [unfinished] = incomplete.report.results;
      assert.equal(unfinished.status, 'incomplete');
      assert.equal(unfinished.success, false);
      assert.match(unfinished.answer, /Reanudar/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
};

require('./helpers/harness').runCases(cases).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
