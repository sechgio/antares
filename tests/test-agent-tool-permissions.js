'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolvePermission, validateToolRules, temporaryAllowed } = require('../electron/agent-tool-permissions');
const { NEVER_AUTO_APPROVE } = require('../electron/agent-tool-gating');
const catalog = require('../shared/ipc-method-catalog.json');

const write = { name: 'fs_write', module: 'computer', gated: true };

test('herramienta > módulo > canal > modo, con restablecimiento independiente', () => {
  const session = { permission_mode: 'full', tool_rules: [] };
  session.approval_rules = { files: 'deny' };
  const resolve = () => resolvePermission(write, session);
  assert.equal(resolvePermission(write, { permission_mode: 'full' }).level, 'always_allow');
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

test('el permiso temporal solo cubre herramientas sin exigencia de aprobación individual', () => {
  const web = { name: 'web_click', kind: 'native', gated: true };
  for (const tool of [write, web]) {
    assert.equal(temporaryAllowed(resolvePermission(tool, {})), true);
    assert.equal(temporaryAllowed(resolvePermission(tool, {}), { decision: 'ask' }), false);
    assert.equal(temporaryAllowed(resolvePermission(tool, { permission_mode: 'ask' })), false);
    assert.equal(temporaryAllowed(resolvePermission(tool, {}, { files: 'ask', desktop: 'ask' })), false);
  }
  for (const name of ['mail_send', 'slack_post', 'skill_create', 'task_schedule'])
    assert.equal(temporaryAllowed(resolvePermission({ name, gated: true }, {}, {}, { action: 'create' })), false);
});

test('el bloqueo y la pregunta global prevalecen en la ejecución y la vista previa', () => {
  const { policyPreview } = require('../electron/agent-policy-preview');
  for (const [scope, target] of [['tool', 'fs_write'], ['module', 'computer']]) {
    for (const [files, level, decision] of [['ask', 'needs_approval', 'ask'], ['deny', 'blocked', 'block']]) {
      const session = { permission_mode: 'full', approval_rules: { files: 'allow' },
        tool_rules: [{ scope, target, level: 'always_allow' }] };
      const policy = resolvePermission(write, session, { files });
      assert.equal(policy.level, level);
      assert.equal(policy.source, 'channel');
      const preview = mode => policyPreview({ mode, session, globalRules: { files }, sampleActions: ['fs_write'] })[0];
      assert.equal(preview('auto').decision, decision);
      assert.equal(preview('full').decision, 'block');
      session.tool_rules[0].level = 'blocked';
      assert.equal(resolvePermission(write, session, { files }).level, 'blocked');
    }
  }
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

test('solo el script nativo de lectura deja de requerir confirmación con Acceso completo', () => {
  const spec = require('../electron/agent-native-tools').nativeToolSpecs().find(tool => tool.name === 'script_run');
  const full = { permission_mode: 'full' };
  assert.equal(resolvePermission(spec, full).level, 'always_allow');
  for (const permission_mode of ['ask', 'auto', undefined])
    assert.equal(resolvePermission(spec, { permission_mode }).level, 'needs_approval');
  assert.equal(resolvePermission(spec, full, { other: 'deny' }).level, 'blocked');
  assert.equal(resolvePermission(spec, full, { other: 'ask' }).level, 'needs_approval');
  for (const change of [{ kind: 'mcp' }, { module: 'other' }, { gated: true }, { mcp_server: 'external' }])
    assert.equal(resolvePermission({ ...spec, ...change }, full).manual, true);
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

test('consultar skills locales es una lectura y respeta las reglas explícitas', () => {
  for (const name of ['skills_list', 'skills_read']) {
    const spec = { name, kind: 'backend', module: 'agent', gated: false };
    const args = name === 'skills_read' ? { skill_id: 'pdf', file_path: 'references/guide.md' } : {};
    assert.equal(resolvePermission(spec, {}, {}, args).level, 'always_allow', name);
    assert.equal(resolvePermission(spec, {}, { other: 'ask' }, args).level, 'needs_approval');
    assert.equal(resolvePermission(spec, {}, { other: 'deny' }, args).level, 'blocked');
    for (const level of ['needs_approval', 'blocked', 'auto_review']) {
      const tool_rules = [{ scope: 'tool', target: name, level }];
      assert.equal(resolvePermission(spec, { tool_rules }, {}, args).level, level);
    }
    for (const change of [{ gated: true }, { kind: 'mcp' }, { module: 'other' }, { name: 'skills_unknown' }]) {
      assert.equal(resolvePermission({ ...spec, ...change }, { permission_mode: 'full' }).manual, true);
    }
    assert.equal(resolvePermission(spec, {}, {}, { password: 'x' }).manual, true);
  }
});

test('descubrir herramientas y seguir trabajos locales no exige otra aprobación en modo automático', () => {
  for (const [name, kind, module, args] of [
    ['tools_load', 'meta', 'agent', { names: ['shell_run'] }],
    ['mcp_search', 'meta', 'agent', { query: 'facturas' }],
    ['shell_job_status', 'backend', 'computer', { job_id: 'a'.repeat(32) }],
    ['shell_output', 'backend', 'computer', { output_id: 'a'.repeat(32) }],
    ...['time', 'file', 'shell_job', 'autoimg_operation'].map((event) => ['wait_event', 'meta', 'agent', { kind: event }]),
  ]) {
    const spec = { name, kind, module, gated: false };
    const check = (session = {}, rules = {}, params = args) => resolvePermission(spec, session, rules, params);
    const { channel } = check();
    for (const mode of [undefined, 'auto', 'full']) {
      const permission = check({ permission_mode: mode });
      assert.equal(permission.level, 'always_allow', name);
      assert.equal(permission.direct, true);
    }
    assert.equal(check({ permission_mode: 'ask' }).level, 'needs_approval');
    assert.equal(check({}, { [channel]: 'deny' }).level, 'blocked');
    assert.equal(check({ approval_rules: { [channel]: 'ask' } }).level, 'needs_approval');
    assert.equal(check({}, {}, { ...args, password: 'x' }).manual, true);
    for (const level of ['blocked', 'needs_approval', 'auto_review']) {
      const tool_rules = [{ scope: 'tool', target: name, level }];
      assert.equal(check({ tool_rules }).level, level);
    }
    for (const change of [{ gated: true }, { kind: 'mcp' }, { module: 'untrusted' }]) {
      assert.equal(resolvePermission({ ...spec, ...change }, {}, {}, args).manual, true);
    }
  }
  for (const kind of ['http', 'gmail_new', 'outlook_new', 'github_run', 'unknown']) {
    const spec = { name: 'wait_event', kind: 'meta', module: 'agent', gated: false };
    assert.equal(resolvePermission(spec, {}, {}, { kind }).manual, true);
  }
  for (const name of ['shell_job_cancel', 'shell_unknown']) {
    const spec = { name, kind: 'backend', module: 'computer', gated: true };
    assert.equal(resolvePermission(spec, { permission_mode: 'full' }).manual, true);
  }
});

test('PowerShell solo se autoriza por modo en Acceso completo y conserva el control de cada ejecución', () => {
  for (const name of ['shell_run', 'shell_job_start']) {
    const spec = { name, kind: 'backend', module: 'computer', gated: true };
    const full = { permission_mode: 'full' };
    const policy = resolvePermission(spec, full);
    assert.equal(policy.level, 'always_allow');
    assert.equal(policy.manual, false);
    assert.equal(policy.direct, false);
    for (const permission_mode of ['auto', 'ask', undefined]) {
      const tool_rules = [{ scope: 'tool', target: name, level: 'always_allow' }];
      assert.equal(resolvePermission(spec, { permission_mode, tool_rules }).level, 'needs_approval');
    }
    assert.equal(resolvePermission(spec, full, { terminal: 'deny' }).level, 'blocked');
    assert.equal(resolvePermission(spec, { ...full, approval_rules: { terminal: 'ask' } }).level, 'needs_approval');
    for (const level of ['needs_approval', 'blocked', 'auto_review']) {
      const tool_rules = [{ scope: 'tool', target: name, level }];
      assert.equal(resolvePermission(spec, { ...full, tool_rules }).level, level);
    }
    assert.equal(resolvePermission(spec, full, {}, { password: 'x' }).manual, true);
    for (const fake of [{ gated: false }, { kind: 'mcp' }, { module: 'agent' }, { channel: 'files' }, { mcp_server: 'x' }]) {
      assert.equal(resolvePermission({ ...spec, ...fake }, full).manual, true);
    }
  }
});

test('preguntar por cambios en Archivos no interrumpe las lecturas del backend', () => {
  const session = { approval_rules: { files: 'ask' } };
  for (const name of ['fs_list', 'fs_read', 'fs_search']) {
    const spec = { name, kind: 'backend', module: 'computer', gated: false };
    const permission = resolvePermission(spec, session);
    assert.equal(permission.level, 'always_allow', name);
    assert.equal(permission.direct, true);
    assert.equal(resolvePermission(spec, {}, { files: 'ask' }).level, 'needs_approval');
    assert.equal(resolvePermission(spec, {}, { files: 'deny' }).level, 'blocked');
    assert.equal(resolvePermission(spec, session, { files: 'deny' }).level, 'blocked');
    for (const level of ['blocked', 'needs_approval', 'auto_review']) {
      for (const [scope, target] of [['tool', name], ['module', spec.module]]) {
        const tool_rules = [{ scope, target, level }];
        assert.equal(resolvePermission(spec, { ...session, tool_rules }).level, level);
      }
    }
    for (const change of [{ gated: true }, { kind: 'native' }, { name: 'fs_unknown' }]) {
      assert.equal(resolvePermission({ ...spec, ...change }, session).level, 'needs_approval');
    }
  }
  for (const name of ['fs_write', 'fs_edit']) {
    assert.equal(resolvePermission({ ...write, name }, { ...session, permission_mode: 'full' }).level, 'needs_approval');
  }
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
