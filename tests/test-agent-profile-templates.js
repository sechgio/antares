'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { exportTemplate, validateTemplate, TEMPLATE_FORMAT } = require('../electron/agent-profile-templates');

const profile = {
  id: 'abc123',
  name: 'Revisor fiscal',
  color: '#FFAA00',
  description: 'Revisa facturas',
  role: 'reviewer',
  instructions: 'Sé riguroso',
  starter: 'Hola',
  tools: ['fs_read', 'fs_write'],
  tools_deny: ['shell_run'],
  memory_scope: 'own',
  daily_tokens: 50000,
  max_routines: 5,
  routine_min_minutes: 15,
  model: { provider: 'openai', model: 'gpt-4' },
  created_at: 1,
  updated_at: 2,
};

test('export omite identidad local y estado, conserva configuración', () => {
  const bundle = exportTemplate(profile);
  assert.equal(bundle.format, TEMPLATE_FORMAT);
  assert.equal(bundle.name, 'Revisor fiscal');
  assert.deepEqual(bundle.tools, ['fs_read', 'fs_write']);
  assert.deepEqual(bundle.tools_deny, ['shell_run']);
  assert.equal(bundle.memory_scope, 'own');
  assert.deepEqual(bundle.model, { provider: 'openai', model: 'gpt-4' });
  assert.ok(
    !('id' in bundle) && !('created_at' in bundle) && !('updated_at' in bundle),
    'sin identidad ni timestamps locales',
  );
});

test('export de perfil mínimo no inventa campos', () => {
  const bundle = exportTemplate({ id: 'x', name: 'n', role: 'explorer', instructions: 'i', tools: null });
  assert.deepEqual(
    Object.keys(bundle)
      .filter((k) => k !== 'format')
      .sort(),
    ['instructions', 'name', 'role'],
  );
  assert.ok(!('tools' in bundle), 'tools null significa todas: no se exporta');
});

test('validate acepta exportación roundtrip y produce params de creación', () => {
  const params = validateTemplate(exportTemplate(profile));
  assert.equal(params.name, 'Revisor fiscal');
  assert.equal(params.role, 'reviewer');
  assert.deepEqual(params.tools, ['fs_read', 'fs_write']);
  assert.equal(params.daily_tokens, 50000);
  assert.equal(params.max_routines, 5);
  assert.equal(params.routine_min_minutes, 15);
});

test('validate rechaza límites de rutinas fuera del rango o no enteros', () => {
  const minimal = { format: TEMPLATE_FORMAT, name: 'x' };
  for (const value of [0, 11, 1.5, '5']) {
    assert.throws(() => validateTemplate({ ...minimal, max_routines: value }), /máximo de rutinas/);
  }
  for (const value of [4, 1441, 5.5, '30']) {
    assert.throws(() => validateTemplate({ ...minimal, routine_min_minutes: value }), /intervalo mínimo/);
  }
});

test('validate rechaza formato desconocido, campos extra y tipos malos', () => {
  assert.throws(() => validateTemplate(null), /objeto JSON/);
  assert.throws(() => validateTemplate({ format: 'otro/v9', name: 'x' }), /Formato de plantilla no reconocido/);
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT }), /necesita un nombre/);
  assert.throws(
    () => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', api_key: 'secreto' }),
    /campos no reconocidos/,
  );
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', tools: 'fs_read' }), /lista de texto/);
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', tools: [1] }), /lista de texto/);
  assert.throws(
    () => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', model: { provider: 1 } }),
    /proveedor y modelo/,
  );
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', daily_tokens: 'mil' }), /entero/);
});

test('validate rechaza plantillas gigantes', () => {
  const big = { format: TEMPLATE_FORMAT, name: 'x', instructions: 'y'.repeat(70 * 1024) };
  assert.throws(() => validateTemplate(big), /tamaño máximo/);
});

test('export incluye IDENTITY y excluye USER por defecto al compartir', () => {
  const identity = '# Identidad\n- Nombre: Antares';
  const withIdentity = { ...profile, soul: 'Tono cálido', identity, user: 'Firma como Ana' };
  assert.equal(exportTemplate(withIdentity).soul, 'Tono cálido');
  assert.equal(exportTemplate(withIdentity).identity, identity);
  assert.equal('user' in exportTemplate(withIdentity), false);
  const shared = exportTemplate(withIdentity);
  assert.equal(shared.soul, 'Tono cálido');
  assert.equal('user' in shared, false);
  assert.deepEqual(validateTemplate(shared).soul, 'Tono cálido');
  assert.equal(validateTemplate(exportTemplate(withIdentity, { includeUser: true })).user, 'Firma como Ana');
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', user: 1 }), /user debe ser texto/);
});

test('la plantilla de informes viaja sin permisos, rutas, resultados ni credenciales', () => {
  const bundle = exportTemplate({
    ...profile, routine_template: 'field_report', workspace: 'C:/Informes', field_report: { binding: 'grant' },
    trial_id: 'private-trial', api_key: 'secret',
  });
  assert.equal(bundle.format, 'antares-agent-template/v2');
  assert.equal(validateTemplate(bundle).routine_template, 'field_report');
  for (const key of ['workspace', 'field_report', 'trial_id', 'api_key']) {
    assert.equal(key in bundle, false);
    assert.throws(() => validateTemplate({ ...bundle, [key]: 'local' }), /campos no reconocidos/);
  }
  assert.throws(() => validateTemplate({ ...bundle, format: TEMPLATE_FORMAT }), /campos no reconocidos/);
});
