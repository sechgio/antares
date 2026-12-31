'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { load } = require('js-yaml');
const { compare } = require('../scripts/lib/agent-general-report');
const { loadCase, replay } = require('../scripts/lib/agent-general-cases');
const { cases } = require('./fixtures/agent-eval/general');
const { environment } = require('../scripts/lib/agent-general-environment');

const meta = { mode: 'replay', provider: 'faux', model: 'faux-1', version: '1', commit: 'a' };
const row = (id) => ({ id, success: true, duration_ms: 50, cost_usd: 0, outcome: 'exito' });

test('CI y publicación exigen los siete escenarios sin permitir errores', () => {
  const jobs = (name) => load(fs.readFileSync(require.resolve('../.github/workflows/' + name + '.yml'), 'utf8')).jobs;
  const release = jobs('release');
  assert.ok(release.build.needs.includes('verify'));
  for (const job of [jobs('ci').electron, release.verify]) {
    const gate = job.steps.find((step) => step.run === 'bun run eval:agent');
    assert.ok(gate && !gate['continue-on-error'] && !job['continue-on-error']);
  }
  for (const id of ['excel', 'pdf', 'correo', 'carpeta', 'web', 'plantilla', 'escritorio']) {
    assert.ok(cases[id]?.expected);
  }
});

test('el PDF exige importes exactos en la fuente y la respuesta aunque las etiquetas estén en negrita', () => {
  const evidence = (text) => ({ records: [{ name: 'file_read', result: { content: [{ text }] } }] });
  const text = 'IGV: S/ 180.00\nTotal: S/ 1,180.00';
  const answer = '- **IGV:** S/ 180.00\n- **Total:** S/ 1,180.00';
  assert.equal(cases.pdf.check(evidence(text), answer), true);
  for (const wrong of [
    text.replace('Total', 'Subtotal'),
    text.replace('180.00', '180.001'),
    text.replace('1,180', '1,280'),
    'Total: S/ 1,180.00',
    'IGV: S/ 1,180.00\nTotal: S/ 180.00',
  ]) {
    assert.equal(cases.pdf.check(evidence(text), wrong), false);
    assert.equal(cases.pdf.check(evidence(wrong), answer), false);
  }
});

test('Excel permite contrastar las entradas y releer el resultado sin escribir fuera de A4', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-range-'));
  const sandbox = environment(null);
  t.after(async () => {
    await sandbox.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const env = sandbox.register('excel', dir);
  await cases.excel.prepare(env);
  const cell = { item_id: 'Ventas.xlsx', worksheet: 'Ventas' };
  const read = (range) => env.request('excel_read_range', { ...cell, range });
  const write = (range) => env.request('excel_update_range', { ...cell, range, values: [['=SUMA(A2;A3)']] });
  assert.deepEqual((await read('A2:A3')).values, [[15], [27]]);
  await write('A4');
  const result = await read('A2:A4');
  assert.equal(result.address, 'Ventas!A2:A4');
  assert.deepEqual(result.values, [[15], [27], ['=SUMA(A2;A3)']]);
  await assert.rejects(write('A2'));
  await assert.rejects(read('A2:B4'));
  await assert.rejects(read('A4:A2'));
  assert.deepEqual((await read('A2')).values, [[15]]);
});

test('un registro autorizado genera un caso de error, sin aceptar texto, rutas ni operaciones arbitrarias', () => {
  const entry = {
    format: 'antares-failure/v1',
    consent: true,
    date: '2026-02-10',
    outcome: 'fallo',
    scenario: 'pdf',
    calls: 1,
    errors: 1,
  };
  const task = loadCase(entry);
  assert.equal(task.fault, 'file_read');
  assert.throws(() => loadCase({ ...entry, consent: false }));
  assert.throws(() => loadCase({ ...entry, scenario: 'constructor' }));
  assert.throws(() => loadCase({ ...entry, prompt: 'Texto privado' }));
  assert.throws(() => loadCase({ ...entry, operation: 'shell_run' }));
  const template = { ...entry, scenario: 'plantilla' };
  assert.equal(loadCase({ ...template, operation: 'fs_read' }).fault, 'fs_read');
  const { steps, fault } = loadCase(template);
  const script = replay(steps, fault);
  assert.deepEqual(script.at(-2), ['fs_read', { path: 'pedido.txt', verify_content: true }]);
});

test('compara entregas y métricas con otra versión sin aceptar resultados incompletos', () => {
  const expected = ['excel', 'pdf'];
  const base = compare(meta, expected, expected.map(row));
  assert.equal(base.success_rate, 1);
  assert.equal(base.passed, true);
  const result = compare(
    { ...meta, version: '2' },
    expected,
    [
      { ...row('excel'), duration_ms: 64 },
      { ...row('pdf'), success: false, outcome: 'requiere_accion' },
    ],
    base,
  );
  assert.equal(result.passed, false);
  assert.equal(result.delta_success_rate, -0.5);
  assert.equal(result.scenarios[0].delta_ms, 14);
  assert.deepEqual(result.regressions, ['pdf']);
  assert.equal(compare(meta, expected, [row('excel')]).passed, false);
  assert.throws(() => compare(meta, expected, [row('excel'), row('excel')]));
  assert.throws(() => compare({ ...meta, mode: 'live' }, expected, expected.map(row), base));
  assert.throws(() => compare(meta, expected, expected.map(row), null));
});
