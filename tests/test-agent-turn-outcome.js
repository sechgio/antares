'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');
const { conversation, ctx } = require('../electron/agent-shared');
const { startPythonProbe } = require('./helpers/python-probe');

const fileProbe = `
import json, sys
from pathlib import Path
from openpyxl import Workbook, load_workbook
from backend.core.agent.documents import read_file
from backend.core.agent.computer_files import list_path

root = Path(sys.argv[1])
book = root / 'Ventas.xlsx'
for line in sys.stdin:
    item = json.loads(line)
    args = item['args']
    if item['name'] == 'file_read':
        result = read_file({'path': str(root / args['path'])}, {}, root)
    elif item['name'] == 'fs_list':
        result = list_path(args, {}, root)
    elif item['name'] == 'excel_update_range':
        wb = Workbook()
        wb.active.title = args['worksheet']
        wb.active[args['range']] = args['values'][0][0]
        wb.save(book)
        result = {'item_id': args['item_id'], 'address': 'Ventas!B2'}
    else:
        wb = load_workbook(book)
        if item.get('wrong'):
            wb.active['B2'] = 0
            wb.save(book)
            wb = load_workbook(book)
        result = {'item_id': args['item_id'], 'address': args['worksheet'] + '!' + args['range'],
                  'values': [[wb[args['worksheet']][args['range']].value]]}
    print(json.dumps({'id': item['id'], 'result': result}))
`;

function skillOutcomes() {
  const { observeTool, outputCheck, finishOutcome } = require('../electron/agent-turn-outcome');
  const reply = (text) => ({ stopReason: 'stop', content: [{ type: 'text', text }] });
  const spec = { name: 'skills_read', module: 'agent', kind: 'backend', replay_safe: true };
  for (const [format, invalid, valid] of [
    ['Secciones: Respuesta | Fuentes', '## Respuesta\nSí.\n## Fuentes', '## Respuesta\nSí.\n## Fuentes\nPág. 4'],
    ['Tabla: Mes | Total', '|Mes|Costo|\n|---|---|\n|Ene|3|', '|Mes|Total|\n|---|---|\n|Ene|3|'],
    ['Lista', 'Texto', '- Primer punto'],
    ['Lista de 2 elementos', '- Uno', '- Uno\n- Dos'],
    ['JSON: total | fuente', '{"total":15}', '{"total":15,"fuente":"adjunto"}'],
    ['Devuelve una tabla Markdown con columnas Mes y Total.', 'Texto', '| Mes | Total |\n| --- | --- |\n| Ene | 3 |'],
    ['JSON', '{', '{"mes": "enero"}'],
  ]) {
    const turn = { observed: true };
    const check = (text) => outputCheck(reply(text), turn, { conversationId: 'formato' });
    const read = (content, offset, next_offset, file_path = 'SKILL.md') =>
      observeTool(turn, spec, {}, { id: 'a', file_path, content, offset, next_offset }, false);
    read('Instrucciones antiguas', 0, null);
    read('## Resultado\nJSON', 0, null, 'guia.md');
    assert.deepEqual(check(invalid), {});
    read('## Resul', 0, 8);
    read('tado\n' + format, 8, null);
    assert.match(check(invalid).check.continue, /formato/);
    assert.equal(check(invalid).check, undefined);
    const bad = reply(invalid);
    finishOutcome(turn, bad);
    assert.equal(bad.outcome, 'requiere_accion');
    assert.match(bad.summary, /formato/);
    assert.deepEqual(check(valid), {});
    const good = reply(valid);
    finishOutcome(turn, good);
    assert.equal(good.outcome, 'exito');
    observeTool(turn, { name: 'skill_create', module: 'agent' }, {}, { id: 'a', updated: true }, false);
    const edited = reply('Versión guardada');
    finishOutcome(turn, edited);
    assert.doesNotMatch(edited.summary, /formato/);
  }
}

function evidenceOutcomes() {
  const { observeTool } = require('../electron/agent-turn-outcome');
  const send = { name: 'mail_send', kind: 'backend' };
  const args = { draft_id: 'draft' };
  const turn = {};
  observeTool(turn, send, args, {}, true);
  assert.equal(turn.unconfirmedSends.size, 1);
  observeTool(turn, send, args, { uncertain: true }, false);
  assert.equal(turn.unconfirmedSends.size, 1);
  assert.equal(turn.uncertain, true);
  observeTool(turn, send, args, {}, false);
  assert.equal(turn.unconfirmedSends.size, 0);
  const generate = { name: 'document_generate' };
  const file = { sha256: 'digest', pages: 1 };
  const partial = {};
  observeTool(partial, generate, {}, { artifact: { files: [file, { pages: 0 }] } }, false);
  assert.equal(partial.uncertain, true);
  assert.equal(partial.observed, undefined);
  const complete = {};
  observeTool(complete, generate, {}, { artifact: { files: [file] } }, false);
  assert.equal(complete.observed, true);
  const truncated = {};
  observeTool(truncated, generate, {}, { artifact: { files: [file] }, truncated: true }, false);
  assert.equal(truncated.uncertain, true);
  assert.equal(truncated.observed, undefined);
}

async function main() {
  evidenceOutcomes();
  skillOutcomes();
  const { fauxProvider, fauxToolCall, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'antares-outcomes-')));
  const provider = fauxProvider();
  runtime._internal._providerOverrides.set('faux', provider.provider);
  const tools = ['file_read', 'fs_list', 'shell_run', 'excel_update_range', 'excel_read_range'].map((name) => {
    const gated = ['shell_run', 'excel_update_range'].includes(name);
    const string = { type: 'string', description: 'Destino o comando de la operación de prueba' };
    const properties = name.startsWith('excel_')
      ? {
          item_id: string,
          worksheet: string,
          range: string,
          ...(gated && {
            values: {
              type: 'array',
              description: 'Valores por celda',
              items: { type: 'array', items: { type: 'number' } },
            },
          }),
        }
      : name === 'shell_run'
        ? { command: string, cwd: string }
        : { path: string };
    return {
      name,
      kind: 'backend',
      module: 'computer',
      gated,
      replay_safe: !gated,
      inputSchema: { type: 'object', properties, additionalProperties: false },
    };
  });
  const destination = path.join(dir, 'PDF');
  const pdf = 'valorizacion-014.pdf';
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'agent-eval', pdf), path.join(dir, pdf));
  fs.copyFileSync(path.join(dir, pdf), path.join(dir, 'otro.pdf'));
  const probe = startPythonProbe('Artefactos del turno', fileProbe, { args: [dir] });
  let wrong = false;
  let readError = false;
  const bothReading = Promise.withResolvers();
  let active = 0;
  let peak = 0;
  async function dispatch(name, args) {
    if (name === 'excel_read_range' && readError) return { error: 'No se pudo releer la hoja' };
    if (name.startsWith('excel_')) return probe.request({ name, args, wrong });
    if (name === 'shell_run') {
      fs.mkdirSync(destination);
      fs.renameSync(path.join(dir, pdf), path.join(destination, pdf));
      return { exit_code: 0, cwd: dir };
    }
    if (name === 'fs_list') return probe.request({ name, args });
    if (args.path === 'missing.pdf') return { error: 'No existe' };
    peak = Math.max(peak, ++active);
    if (active === 2) bothReading.resolve();
    const timeout = setTimeout(() => bothReading.reject(new Error('Las lecturas no se solaparon')), 5000);
    try {
      await bothReading.promise;
    } finally {
      clearTimeout(timeout);
    }
    const result = await probe.request({ name, args });
    assert.match(result.content[0].text, /Firma del supervisor: pendiente/);
    active--;
    return result;
  }
  const bridge = async (method, params) => {
    if (method === 'agent_internal_tools') return { tools };
    if (method === 'agent_internal_dispatch')
      return { result: JSON.stringify(await dispatch(params.name, params.params)) };
    if (method === 'agent_internal_provider')
      return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_approval_ensure')
      return {
        approval: {
          ...params,
          id: params.call_id,
          status: params.params.item_id === 'denied' ? 'denied' : 'approved',
          source: 'manual',
        },
      };
    if (method === 'agent_internal_memory_context') return { context: '' };
    if (method === 'agent_internal_memory_capture_input') return { since_ts: Date.now() };
    if (method === 'agent_internal_mentions') return { modules: [], unknown: [], ambiguous: [] };
    if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
    if (method === 'agent_internal_activity') return { attention: {} };
    return require('./helpers/session-cleanup')(method);
  };
  const options = {
    dir,
    dbPath: path.join(dir, 'agent.sqlite'),
    bridge,
    skipImport: true,
    batchWindowMs: 0,
    retry: { enabled: false },
  };
  try {
    await runtime.open(options);
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    const session_id = session.id;
    await runtime.handlers.agent_session_permissions_set({ id: session_id, permission_mode: 'full' });
    await runtime.handlers.agent_tools_set({ session_id, names: tools.map(({ name }) => name) });
    const list = async () => (await runtime.handlers.agent_messages_list({ session_id })).messages;
    const round = (...calls) => fauxAssistantMessage(calls, { stopReason: 'toolUse' });
    const run = async (content, rounds, answer, expected) => {
      provider.setResponses([...rounds, typeof answer === 'string' ? fauxAssistantMessage(answer) : answer]);
      await runtime.handlers.agent_message_send({ session_id, content });
      await (await conversation(session_id)).waitForIdle(ctx());
      const last = (await list()).at(-1);
      assert.equal(last.outcome, expected, JSON.stringify((await list()).slice(-7)));
      if (expected) assert.match(last.summary, /^[^\r\n]{1,180}$/);
    };
    const read = (file) => fauxToolCall('file_read', { path: file });
    await run('Resume los PDF', [round(read(pdf), read('otro.pdf'))], 'Valorización 014.\nFirma pendiente.', 'exito');
    assert.equal(peak, 2);
    assert.equal((await list()).at(-1).summary, 'Valorización 014.');
    await run('Resume ambos archivos', [round(read('missing.pdf'), read(pdf))], 'Solo pude leer uno.', 'fallo');
    await run(
      'Resume de nuevo',
      [round(read(pdf))],
      fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'Proveedor no disponible' }),
      'fallo',
    );
    const target = { item_id: 'book-1', worksheet: 'Ventas', range: 'B2' };
    const edit = () => round(fauxToolCall('excel_update_range', { ...target, values: [[42]] }));
    const check = () => round(fauxToolCall('excel_read_range', target));
    await run('Edita Excel', [edit(), fauxAssistantMessage('Listo'), check()], 'B2 vale 42.', 'exito');
    assert.deepEqual((await probe.request({ name: 'excel_read_range', args: target })).values, [[42]]);
    await run(
      'Verifica la celda correcta',
      [edit(), round(fauxToolCall('excel_read_range', { ...target, range: 'B3' })), fauxAssistantMessage('Listo')],
      'Todo listo.',
      'requiere_accion',
    );
    wrong = true;
    await run('Edita otra vez', [edit(), check()], 'Todo listo.', 'requiere_accion');
    assert.doesNotMatch((await list()).at(-1).content, /Todo listo/);
    wrong = false;
    readError = true;
    await run('Relectura fallida', [edit(), check()], 'Todo listo.', 'requiere_accion');
    readError = false;
    await run(
      'Sin permiso',
      [round(fauxToolCall('excel_update_range', { ...target, item_id: 'denied', values: [[0]] })), check()],
      'Todo listo.',
      'requiere_accion',
    );
    assert.doesNotMatch((await list()).at(-1).content, /Todo listo/);
    await run('Resume el archivo', [round(read('missing.pdf'))], 'No pude abrirlo.', 'fallo');
    await run(
      'Ordena la carpeta',
      [
        round(fauxToolCall('fs_list', {})),
        round(fauxToolCall('shell_run', { cwd: dir, command: 'Move-Item' })),
        round(fauxToolCall('fs_list', { path: dir }), fauxToolCall('fs_list', { path: destination })),
      ],
      'Moví el PDF.',
      'exito',
    );
    assert.deepEqual(fs.readdirSync(destination), [pdf]);
    fs.renameSync(path.join(destination, pdf), path.join(dir, pdf));
    fs.rmdirSync(destination);
    await run(
      'Mueve el PDF y comprueba el destino',
      [
        round(fauxToolCall('fs_list', {})),
        round(fauxToolCall('shell_run', { cwd: dir, command: 'Move-Item' })),
        round(fauxToolCall('fs_list', {})),
        fauxAssistantMessage('Hecho.'),
      ],
      'Todo listo.',
      'requiere_accion',
    );
    assert.match((await list()).at(-1).content, /origen y destino/);
    const reading = Promise.withResolvers();
    provider.setResponses([
      round(read('otro.pdf')),
      async (_context, { signal }) => {
        reading.resolve();
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        return fauxAssistantMessage('Interrumpido', { stopReason: 'aborted' });
      },
    ]);
    await runtime.handlers.agent_message_send({ session_id, content: 'Lee el segundo PDF' });
    await reading.promise;
    await runtime.handlers.agent_turn_cancel({ session_id });
    await (await conversation(session_id)).waitForIdle(ctx());
    assert.equal((await list()).at(-1).outcome, 'requiere_accion');
    await run('Hola', [], 'Hola', undefined);
    const outcomes = async () =>
      (await list()).filter((m) => m.outcome).map(({ outcome, summary }) => [outcome, summary]);
    const before = await outcomes();
    assert.equal(before.length, 12);
    await runtime.shutdown();
    await runtime.open(options);
    assert.deepEqual(await outcomes(), before);
    console.log('Resultados por turno, lecturas paralelas y reapertura de SQLite verificados');
  } finally {
    await probe.close();
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
