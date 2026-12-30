'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { turnState } = require('../electron/agent-turn-state');
const { prepareReply } = require('../electron/agent-response');
const { beforeTool } = require('../electron/agent-tool-gating');

test('el servidor bloquea escrituras en planes y simulaciones antes de pedir permisos', async () => {
  const api = { conversationId: 'plan-only' };
  const turn = turnState(api.conversationId);
  const history = [];
  for (const content of [
    'Dame un plan para cambiar el Excel',
    'Simula la operación',
    'Quiero revisarlo antes de actuar',
    'Ejecuta una simulación sin modificar nada',
    'Planifica cómo ordenar mis informes',
    'Hazme un plan',
    'Solo un plan',
    'Incluye también los archivos PDF',
  ]) {
    history.push({ role: 'user', content });
    await prepareReply(turn, history, {});
    for (const name of ['fs_write', 'shell_run', 'mail_send', 'script_run', 'agent_delegate']) {
      const decision = await beforeTool({ name, arguments: {} }, api, {});
      assert.match(decision.block, /planificar/, content);
    }
  }
  history.push({ role: 'user', content: 'Ejecuta ahora el plan' });
  await prepareReply(turn, history, {});
  assert.equal(turn.previewOnly, false);
});

test('tras analizar otros datos un archivo ausente no se sustituye ni genera un plan', async () => {
  const turn = { calls: new Map() };
  await prepareReply(
    turn,
    [
      { role: 'user', content: 'Analiza datos del trimestre' },
      { role: 'assistant', content: 'Total: 995' },
      { role: 'user', content: 'Lee ventas.pdf' },
    ],
    {},
  );
  const outcome = require('../electron/agent-turn-outcome');
  outcome.observeTool(
    turn,
    { name: 'fs_read' },
    { path: 'ventas.pdf' },
    { error: 'El archivo no existe', code: 'not_found' },
    true,
  );
  const answer = { stopReason: 'stop', content: [{ type: 'text', text: 'Total: 995' }] };
  outcome.finishOutcome(turn, answer);
  assert.equal(answer.outcome, 'requiere_accion');
  assert.match(answer.content[0].text, /Adjúntalo/);
  assert.doesNotMatch(answer.content[0].text, /995/);
  assert.match(
    (await require('../electron/agent-response').replyTool(turn, { name: 'task_plan' }, () => assert.fail())).block,
    /archivo/,
  );
});

test('una fuente sin conectar permite continuar con las demás y conserva el pendiente', async () => {
  const turn = {};
  const outcome = require('../electron/agent-turn-outcome');
  outcome.observeTool(
    turn,
    { name: 'gmail_search' },
    {},
    { error: 'Conecta Google', code: 'connection_required', provider: 'google' },
    true,
  );
  outcome.observeTool(turn, { name: 'fs_read', replay_safe: true }, {}, { content: '23' }, false);
  const answer = { stopReason: 'stop', content: [{ type: 'text', text: 'Hay 23 casos en el archivo.' }] };
  outcome.finishOutcome(turn, answer);
  assert.equal(answer.outcome, 'requiere_accion');
  assert.match(answer.content[0].text, /23/);
});

test('script_run serializa cambios de plan, mantiene el último y respeta el catálogo autorizado', async () => {
  const { dispatchScript } = require('../electron/agent-script');
  const dir = require('node:os').tmpdir();
  const updates = [];
  const spec = { name: 'task_plan', kind: 'backend', gated: false };
  const host = {
    toolSpecs: new Map([[spec.name, spec]]),
    requireSession: async () => ({}),
    draftsDir: () => dir,
    conversation: async () => ({ agent: async () => ({ tools: [spec] }) }),
    profileToolFilter: async () => null,
    runTool: async (tool, args) => {
      if (!updates.length && args.steps) await new Promise((resolve) => setImmediate(resolve));
      updates.push(args);
      return {
        plan: { goal: 'Revisar', steps: [{ id: 'a', title: 'Leer', status: args.steps ? 'pending' : 'done' }] },
      };
    },
  };
  const args = {
    language: 'python',
    script: [
      "await call_tool('task_plan', {'goal':'Revisar','steps':[{'id':'a','title':'Leer','status':'pending'}]})",
      "await call_tool('task_plan', {'updates':[{'id':'a','status':'done','evidence':'12 filas'}]})",
    ].join('\n'),
  };
  const { text } = await dispatchScript(args, 's', {}, {}, host);
  const result = JSON.parse(text);
  assert.equal(result.error, undefined);
  assert.equal(updates.length, 2);
  assert.equal(result.plan.steps[0].status, 'done');
  host.profileToolFilter = async () => () => false;
  await dispatchScript(args, 's', {}, {}, host);
  assert.equal(updates.length, 2);
});

test('contrasta un CSV sin omitir duplicados ni mezclar monedas', () => {
  const { auditTable } = require('../electron/agent-artifact-criteria');
  const script = [
    'from backend.core.agent.documents import read_file',
    'from pathlib import Path',
    'import json, tempfile',
    'with tempfile.TemporaryDirectory() as tmp:',
    '    root = Path(tmp).resolve()',
    '    path = root / "datos.csv"',
    '    path.write_text("Zona;Importe;Moneda\\nSur;5,25;PEN\\nSur;5,25;PEN\\nEste;2;PEN\\nNorte;;PEN\\n", encoding="utf-8")',
    '    print(json.dumps(read_file({"path": str(path)}, {}, root)))',
  ].join('\n');
  const data = JSON.parse(
    require('node:child_process').execFileSync('uv', ['run', '--locked', '--extra', 'dev', 'python', '-c', script], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  );
  const { rows } = data;
  const a = auditTable(data);
  assert.equal(a.duplicates, 1);
  assert.equal(a.empty, 1);
  assert.equal(a.rows, 4);
  assert.equal(a.totals[0].sum, 12.5);
  assert.equal(a.totals[0].byGroup, 12.5);
  assert.match(a.method, /duplicados/);
  rows[1].Moneda = 'USD';
  assert.deepEqual(auditTable(data).totals, []);
  assert.equal(auditTable({ ...data, total_rows: 100 }).partial, true);
});
