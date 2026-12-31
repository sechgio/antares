'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detect } = require('../electron/agent-skill-candidates');
const session = (id) => ({ id, profile: { id: 'p' } });
const procedure = { id: 'abc', version: 2, applied: ['s1', 's2', 's3'] };
const run = (i, fields = {}) => ({
  id: 'r' + i,
  session_id: 's' + i,
  verified_at: 100 + i,
  at: 90 + i,
  status: 'delivered',
  tools: ['fs_read', 'fs_write', 'fs_read'],
  types: ['csv'],
  ...fields,
});
const input = {
  profile: 'p',
  sessions: ['s1', 's2', 's3'].map(session),
  runs: [run(1), run(2)],
  procedures: [procedure],
};
test('tres sesiones, dos resultados verificados y un procedimiento vigente', () => {
  const [item] = detect(input);
  assert.deepEqual(item.sessions, procedure.applied);
  assert.deepEqual(item.runs, ['r1', 'r2']);
  assert.equal(item.last, 102);
  assert.equal(item.frequency, 3);
  assert.deepEqual(detect({ ...input, runs: [run(1), run(1)] }), []);
  assert.deepEqual(detect({ ...input, runs: [run(1), run(2, { verified_at: null })] }), []);
  assert.deepEqual(detect({ ...input, procedures: [{ ...procedure, applied: ['s1', 's2', 's2'] }] }), []);
  for (const patch of [
    { incognito: true },
    { deleted: true },
    { delegation: {} },
    { profile: { id: 'q' } },
    { incognito_periods: [[1, 200]] },
  ]) {
    assert.deepEqual(
      detect({ ...input, sessions: [session('s1'), { ...session('s2'), ...patch }, session('s3')] }),
      [],
    );
  }
  assert.deepEqual(detect({ ...input, known: [{ ...item, status: 'approved' }] }), []);
  assert.equal(detect({ ...input, known: [{ ...item, status: 'approved', version: 1 }] }).length, 1);
});

test('un resultado verificado de otro proceso en la misma sesión no cuenta como uso', () => {
  const files = { ...procedure, steps: [{ tool: 'fs_read' }, { tool: 'fs_write' }] };
  const mail = { ...procedure, id: 'mail', steps: [{ tool: 'mail_send' }] };
  const data = { ...input, procedures: [files, mail] };
  assert.deepEqual(
    detect(data).map((row) => row.procedure),
    ['abc'],
  );
  assert.deepEqual(detect({ ...data, runs: [run(1), run(2, { tools: ['mail_send'] })] }), []);
});

test('diagnostica sesiones, verificación y similitud sin registrar referencias', () => {
  const events = [];
  const skipped = event => events.push(event);
  detect({ ...input, runs: [], skipped });
  assert.deepEqual(events.pop(), { source: 'procedure', sessions: 3, verified: 0, reasons: ['sin_verificacion'] });
  detect({ ...input, procedures: [], skipped });
  assert.deepEqual(events.pop().reasons, ['pocas_sesiones']);
  detect({ ...input, procedures: [], runs: [...input.runs, run(3, { types: ['pdf'] })], skipped });
  assert.deepEqual(events[0].reasons, ['parecido_insuficiente']);
  assert.equal(events[0].similarity, 0.5);
});

test('dos pruebas de la misma versión, sin mezclar versiones ni pruebas de rutina', () => {
  const trial = { id: 'abc', version: 2 };
  const check = (extra) =>
    detect({
      ...input,
      procedures: [{ ...procedure, applied: [] }],
      runs: [run(1, { trial }), run(2, { session_id: 's1', trial, ...extra })],
    });
  assert.equal(check().length, 1);
  assert.equal(detect({ ...input, runs: [run(1, { trial }), run(2)] }).length, 1);
  for (const fields of [
    { trial: { ...trial, version: 1 } },
    { trial: { ...trial, routine_sample: true } },
    { status: 'blocked' },
    { noop: true },
  ])
    assert.deepEqual(check(fields), []);
});
test('las secuencias requieren confirmaciones distintas y suficiente similitud', () => {
  const data = { ...input, procedures: [], runs: [run(1), run(2), run(3)] };
  const [item] = detect(data);
  assert.equal(item.frequency, 3);
  assert.deepEqual(detect({ ...data, known: [{ ...item, status: 'dismissed' }] }), []);
  for (const fields of [
    { verified_at: 0 },
    { session_id: 's1' },
    { tools: ['mail_read', 'web_find'] },
    { types: ['pdf'] },
  ]) {
    assert.deepEqual(detect({ ...data, runs: [run(1), run(2), run(3, fields)] }), []);
  }
  assert.equal(
    detect(
      { ...data, runs: [run(1), run(2), run(3, { types: ['pdf'] })] },
      { ...require('../shared/agent-context.json').skillCrystallize, similarity: 0.45 },
    ).length,
    1,
  );
});

test('vincula solo correcciones posteriores a una lectura exitosa de esa habilidad', () => {
  const { corrections } = require('../electron/agent-skill-candidates');
  const link = { id: 'skill1', hash: 'h', approved_at: 20 };
  const message = (id, role, content, extra = {}) => ({
    id,
    kind: 'pi.' + role,
    model: [{ role, content, timestamp: 20 + id, ...extra }],
  });
  const entries = [
    message(1, 'user', 'Nunca borres el original'),
    message(2, 'assistant', [{ type: 'toolCall', id: 'a', name: 'skills_read', arguments: { skill_id: link.id } }]),
    message(3, 'tool-result', [], { toolName: 'skills_read', toolCallId: 'a' }),
    message(4, 'assistant', []),
    message(5, 'user', 'Nunca omitas la fecha'),
    message(6, 'user', 'En vez de azul usa verde'),
  ];
  const result = corrections(entries, link, 's1');
  assert.equal(result.length, 2);
  assert.equal(result[0].message_id, 5);
  const repeated = entries.concat(message(7, 'user', 'Solo hoy usa rojo'), message(8, 'user', 'En vez de azul usa verde'));
  const linked = corrections(repeated, { approved_at: 0 }, 's1');
  assert.deepEqual(linked.map(row => [row.message_id, row.skill]), [[5, link.id], [6, link.id], [8, link.id]]);
  entries[2].model[0].isError = true;
  assert.deepEqual(corrections(entries, link, 's1'), []);
});
test('la pista usa la descripción aprobada sin cambiar sistema o herramientas', () => {
  const { skillHint } = require('../electron/agent-skill-candidates');
  const links = [{ id: 'abc', description: 'Conciliación mensual del padrón Mirador', name: 'cierre' }];
  assert.match(skillHint('Conciliar Mirador', links), /skills_read.*abc/);
  assert.equal(skillHint('hola', links), '');
});
