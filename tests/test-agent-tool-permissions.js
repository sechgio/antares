'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolvePermission, validateToolRules } = require('../electron/agent-tool-permissions');
const { NEVER_AUTO_APPROVE } = require('../electron/agent-tool-gating');
const catalog = require('../shared/ipc-method-catalog.json');

const write = { name: 'fs_write', module: 'computer', gated: true };

test('herramienta > módulo > canal > modo, con restablecimiento independiente', () => {
  const session = { permission_mode: 'full', tool_rules: [] };
  const resolve = () => resolvePermission(write, session, { files: 'deny' });
  assert.equal(resolvePermission(write, session).level, 'always_allow');
  assert.equal(resolve().level, 'blocked');
  session.tool_rules.push({ scope: 'module', target: 'computer', level: 'needs_approval' });
  assert.equal(resolve().source, 'module');
  session.tool_rules.push({ scope: 'tool', target: 'fs_write', level: 'auto_review' });
  assert.equal(resolve().level, 'auto_review');
  assert.equal(resolve().source, 'tool');
  session.tool_rules.pop();
  assert.equal(resolve().level, 'needs_approval');
  session.tool_rules.pop();
  assert.equal(resolve().source, 'channel');
});

test('el mínimo de seguridad resiste overrides, full y metadatos engañosos', () => {
  for (const name of [
    ...NEVER_AUTO_APPROVE,
    'shell_run',
    'mail_draft',
    'drafts_save',
    'payment_create',
    'password_set',
    'computer_use_action',
    'mcp2__srv__pay_invoice',
  ]) {
    for (const level of ['always_allow', 'auto_review', 'blocked']) {
      const tool_rules = [{ scope: 'tool', target: name, level }];
      const permission = resolvePermission(
        { name, module: 'computer', gated: false },
        { permission_mode: 'full', tool_rules },
      );
      assert.equal(permission.level, level === 'blocked' ? level : 'needs_approval', name);
    }
  }
});

test('el plan y el informe de rutina conservan los permisos explícitos', () => {
  for (const name of ['task_plan', 'task_report', 'status_set', 'task_reflect']) {
    const spec = { name, module: 'plan', gated: false };
    assert.equal(resolvePermission(spec, {}).level, 'always_allow', name);
    for (const level of ['needs_approval', 'blocked']) {
      const tool_rules = [{ scope: 'tool', target: name, level }];
      assert.equal(resolvePermission(spec, { tool_rules }).level, level, name);
    }
    assert.equal(resolvePermission({ ...spec, gated: true }, {}).manual, true, name);
  }
  assert.equal(resolvePermission({ name: 'unknown', module: 'plan', gated: false }, {}).manual, true);
});

test('la regla de conector queda aislada y los parámetros sensibles requieren aprobación', () => {
  const session = { tool_rules: [{ scope: 'module', target: 'mcp:one', level: 'always_allow' }] };
  const spec = { name: 'mcp2__one__update', gated: true, mcp_server_id: 'one' };
  assert.equal(resolvePermission(spec, session).level, 'always_allow');
  assert.equal(resolvePermission({ ...spec, mcp_server_id: 'two' }, session).level, 'needs_approval');
  for (const args of [{ data: { newPassword: 'x' } }, { operation: 'makePayment' }, { field: 'password' }]) {
    assert.equal(resolvePermission(spec, session, {}, args).level, 'needs_approval');
  }
});

test('el catálogo IPC y el validador admiten los mismos cuatro niveles', () => {
  const schema = catalog.methods.agent_session_rules_set.inputSchema;
  assert.ok(!schema.required.includes('tool_rules'));
  const levels = schema.properties.tool_rules.items.properties.level.enum;
  assert.deepEqual(levels, ['always_allow', 'auto_review', 'needs_approval', 'blocked']);
  for (const level of levels) {
    const rule = { scope: 'tool', target: 'fs_write', level };
    assert.deepEqual(validateToolRules([rule]), [rule]);
    assert.throws(() => validateToolRules([rule, rule]));
    assert.throws(() => validateToolRules([{ ...rule, level: 'allow' }]));
  }
});

const { reviewRisk } = require('../electron/agent-tool-permissions');

test('auto-revisión exige evidencia de recursos y nunca eleva una decisión incierta', () => {
  const read = { name: 'fs_read', arguments: { path: 'a.txt' } };
  const create = { name: 'fs_write', arguments: { path: 'a.txt', content: 'hola' } };
  const resource = { path: 'C:/datos/a.txt', exists: false };
  assert.equal(reviewRisk(read, {}).decision, 'escalate');
  assert.equal(reviewRisk(read, { granted: true }).decision, 'allow');
  assert.equal(reviewRisk(read, { granted: false }).decision, 'deny');
  assert.equal(reviewRisk(create, { resources: [resource] }).decision, 'allow');
  assert.equal(reviewRisk(create, { resources: [{ ...resource, exists: true }] }).decision, 'escalate');
  assert.equal(reviewRisk(create, { resources: [{ ...resource, path: 'a.cmd' }] }).decision, 'escalate');
  assert.equal(reviewRisk({ name: 'web_click' }, {}).decision, 'escalate');
  assert.equal(reviewRisk({ name: 'artifact_print' }, {}).decision, 'escalate');
});
