'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verify, targets, criteriaFor, taskResult } = require('../electron/agent-artifact-verification');

test('aplica el criterio de terminado y el esquema antes de registrar una entrega', async () => {
  const schema = { type: 'object', required: ['id'] };
  const report = (done_means) => verify('s', { output_schema: schema, done_means }, '{"id":2}');
  assert.deepEqual((await report('Entrega un JSON')).failures, []);
  assert.ok((await report('Entrega un archivo JSON')).failures.length);
  assert.ok((await report('Entrega dos JSON')).failures.length);
  const job = criteriaFor(
    { done_when: 'Debe incluir "aceptado"', output_schema: { type: 'object', required: ['estado'] } },
    200,
  );
  const review = (report) => taskResult({ id: 'test' }, job, { kind: 'done', output: report, report });
  assert.equal((await review('{}')).kind, 'blocked');
  assert.equal((await review('{"estado":"otro"}')).kind, 'blocked');
  assert.match((await review('{"estado":"aceptado"}')).output, /Esquema verificado/);
  assert.throws(() => criteriaFor({ output_schema: { type: 'inexistente' } }, 200), /output_schema/);
  assert.throws(() => criteriaFor({ output_schema: { type: 'string', pattern: '.*' } }, 200), /output_schema/);
});

test('el traspaso conserva el hallazgo literal y comunica la revisión en el informe', async () => {
  const { review } = require('../electron/agent-delegation-review');
  const { delegationReport } = require('../electron/agent-delegation-delivery');
  const output = 'Faltan la fecha (pág. 1) y la firma (pág. 2).';
  const child = { id: 'review', delegation: { handoff: {}, done_when: 'Revisar la fecha y la firma' } };
  const result = await review(child, { kind: 'done', output }, []);
  assert.equal(result.output, output);
  assert.match(result.verification, /revisión manual/);
  const report = delegationReport(child, [], result);
  assert.ok(report.includes(result.verification));
  assert.ok(report.includes(output));
});

test('distingue archivos producidos, criterios verificables y fuentes de consulta', () => {
  assert.deepEqual(targets('Creé los archivos:\nsalida.csv\nresumen.pdf\nOrigen: datos.csv'), [
    'salida.csv',
    'resumen.pdf',
  ]);
  assert.deepEqual(targets('Generé la versión 1.0.1 de salida.csv'), ['salida.csv']);
  assert.deepEqual(targets('No se generaron archivos:\nsalida.csv\nresumen.pdf'), []);
  assert.deepEqual(targets('Leí datos.csv. Creé salida.json y resumen.csv.'), ['salida.json', 'resumen.csv']);
  assert.deepEqual(targets('He modificado "C:\\Datos\\mi hoja.xlsx".'), ['C:\\Datos\\mi hoja.xlsx']);
  assert.deepEqual(targets('I created output.txt and report.pdf.'), ['output.txt', 'report.pdf']);
  assert.deepEqual(targets('Revisé el PDF origen.pdf y no modifiqué nada.'), []);
  assert.deepEqual(targets('Se creó **resultado.csv**. Actualicé C:\\Mis datos\\Resumen final.xlsx.'), [
    'resultado.csv',
    'C:\\Mis datos\\Resumen final.xlsx',
  ]);
  assert.deepEqual(targets('Se modificó [salida](C:\\Mis datos\\Resumen final.pdf) a partir de origen.csv.'), [
    'C:\\Mis datos\\Resumen final.pdf',
  ]);
  assert.deepEqual(targets('No se actualizó **previo.pdf**. Creé https://ejemplo.test/datos.csv.'), []);
});

test('verifica existencia, fecha, contenido, formato y alcance de la sesión', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'antares-artifact-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const created = Date.now() - 1000;
  const call = async (method, { session_id, resource, resources }) => {
    assert.equal(session_id, 's');
    const file = path.join(dir, resource || resources[0]);
    if (method === 'agent_internal_file_info') {
      const stat = await fs.stat(file).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      return { files: [stat ? { exists: true, size: stat.size, mtime_ms: stat.mtimeMs } : { exists: false }] };
    }
    if (method === 'agent_internal_file_resolve') return { path: file };
    if (method === 'agent_internal_file_preview') {
      const code =
        'from backend.core.agent.file_preview import render_file;from pathlib import Path;import sys;render_file(Path(sys.argv[1]), {})';
      execFileSync('uv', ['run', '--locked', '--extra', 'dev', 'python', '-c', code, file], {
        stdio: 'pipe',
        windowsHide: true,
      });
      return { kind: 'sheet' };
    }
    assert.fail(method);
  };
  const check = (file, fields = {}) => verify('s', { started_at: created, ...fields }, 'Creé ' + file, call);
  assert.match((await check('ausente.txt')).failures[0], /existe/);
  const bad = [
    ['vacio.txt', '', /vacío/],
    ['nota.md', 'TODO: terminar', /marcador/],
    ['algo.txt', '...', /marcador/],
    ['mal.json', '{"x":', /JSON/],
    ['mal.yaml', 'x: [', /YAML/],
    ['mal.csv', '1,2\n3,4', /encabezado/],
    ['roto.csv', 'x,y\n"mal,1', /CSV/],
    ['roto.xlsx', 'no es un libro', /abrir/],
    ['antiguo.txt', 'versión previa', /anterior/],
  ];
  for (const [file, content, reason] of bad) {
    const target = path.join(dir, file);
    await fs.writeFile(target, content);
    if (file === 'antiguo.txt') await fs.utimes(target, 1, 1);
    assert.match((await check(file)).failures[0], reason);
  }
  await fs.writeFile(path.join(dir, 'ok.json'), '{"id": 1}');
  await fs.writeFile(path.join(dir, 'ok.yaml'), 'id: 1');
  await fs.writeFile(path.join(dir, 'ok.csv'), 'nombre,importe\n"Solicitante, A",40');
  const good = await check('ok.json, ok.yaml y ok.csv');
  assert.deepEqual(good.failures, []);
  assert.match(good.summary, /3 archivos verificados/);
  const demand = (done_means) => check('ok.csv', { done_means });
  assert.match((await demand('Entregar dos archivos')).failures.join(' '), /archivos/);
  assert.match((await demand('Entregar un CSV y un PDF')).failures.join(' '), /PDF/);
  assert.match((await demand('Generar un CSV de al menos 3 filas')).failures.join(' '), /filas/);
  assert.match((await demand('La hoja debe contener las columnas nombre e importe y NIS')).failures.join(' '), /NIS/);
  assert.deepEqual((await demand('Un CSV con columnas Nombre e Importe y al menos 1 fila')).failures, []);
  assert.match((await demand('El informe debe ser claro y elegante')).summary, /revisión manual/);
  assert.match((await demand('Entregar un CSV de 2 columnas')).summary, /archivo verificado/);
  assert.match((await demand('Entregar un CSV de 3 columnas')).failures.join(' '), /columnas/);
  assert.match((await check('ok.json', { done_means: 'Entregar falta.pdf' })).failures.join(' '), /falta.pdf/);
  const schema = { type: 'object', required: ['id'], properties: { id: { type: 'number' } } };
  assert.deepEqual((await verify('s', { output_schema: schema }, '{"id":1}', call)).failures, []);
  assert.match((await verify('s', { output_schema: schema }, '{}', call)).failures[0], /esquema/);
});
