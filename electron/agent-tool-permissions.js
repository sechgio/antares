'use strict';

const { channelFor, MANUAL_CHANNELS } = require('./agent-channels');
const { approvalGate } = require('./agent-policy-engine');

const UI_ACTION_TOOLS = new Set([
  'cua_click',
  'cua_drag',
  'cua_scroll',
  'cua_type_text',
  'cua_press_key',
  'cua_hotkey',
  'cua_set_value',
  'cua_invoke_menu',
  'cua_bring_to_front',
]);
const DESKTOP_ACTION_TOOLS = new Set([
  'desktop_click',
  'desktop_type',
  'desktop_key',
  'desktop_scroll',
  'desktop_launch',
  'desktop_focus',
]);
const NEVER_AUTO_APPROVE = new Set([
  'shell_run',
  'computer_use_action',
  'mail_send',
  'slack_post',
  'cua_launch_app',
  'skill_create',
  ...UI_ACTION_TOOLS,
  ...DESKTOP_ACTION_TOOLS,
]);

const INTERNAL_PLAN_TOOLS = new Set(['task_plan', 'task_report', 'status_set', 'task_reflect']);
const LEVELS = ['always_allow', 'auto_review', 'needs_approval', 'blocked'];
const CHANNEL_LEVEL = { allow: 'always_allow', ask: 'needs_approval', deny: 'blocked' };
const SENSITIVE =
  /(?:^|[^a-z])(?:pay(?:ments?)?|pagar|pagos?|checkout|purchase|charge|transfer_funds|passwords?|passwd|contraseñas?|passphrase|create_skill|skill_create|send_mail|mail_send|slack_post)(?:[^a-z]|$)/i;

function validateToolRules(raw) {
  if (!Array.isArray(raw) || raw.length > 1000) throw new Error('Lista de permisos no válida');
  const keys = new Set();
  return raw.map((item) => {
    const { scope, target, level } = item || {};
    if (
      !['tool', 'module'].includes(scope) ||
      typeof target !== 'string' ||
      !target.trim() ||
      target.length > 256 ||
      /[\x00-\x1f]/.test(target) ||
      !LEVELS.includes(level) ||
      Object.keys(item).length !== 3 ||
      keys.has(scope + ':' + target)
    ) {
      throw new Error('Permiso de herramienta no válido o duplicado');
    }
    keys.add(scope + ':' + target);
    return { scope, target, level };
  });
}

function permissionGroup(spec) {
  if (spec.mcp_server_id || spec.mcp_server) return 'mcp:' + (spec.mcp_server_id || spec.mcp_server);
  if (spec.module === 'connections') return 'connections:' + spec.name.split('_')[0];
  return spec.module || 'agent';
}

function sensitiveName(value) {
  return typeof value === 'string' && SENSITIVE.test(value.replace(/([a-z])([A-Z])/g, '$1_$2'));
}

function sensitiveArgs(args, depth = 0) {
  if (!args || typeof args !== 'object') return false;
  if (depth > 12) return true;
  return Object.entries(args).some(
    ([key, value]) =>
      sensitiveName(key) ||
      (['action', 'operation', 'type', 'field', 'selector', 'target'].includes(key) && sensitiveName(value)) ||
      sensitiveArgs(value, depth + 1),
  );
}

function requiresManual(spec, channel, args) {
  if (NEVER_AUTO_APPROVE.has(spec.name)) return true;
  const internalPlan =
    channel === 'other' && spec.module === 'plan' && !spec.gated && INTERNAL_PLAN_TOOLS.has(spec.name);
  if (MANUAL_CHANNELS.has(channel) && !internalPlan) return true;
  return sensitiveName(spec.name) || sensitiveName(spec.mcp_tool) || sensitiveArgs(args);
}

function resolvePermission(spec, session, globalRules = {}, args, sessionOpen = false) {
  const { name, gated } = spec;
  const mode = session.permission_mode || 'auto';
  const channel = spec.channel || channelFor(name, spec.module);
  const rule = session.approval_rules?.[channel] ?? globalRules[channel];
  const group = permissionGroup(spec);
  const overrides = session.tool_rules ?? [];
  const tool = overrides.find((item) => item.scope === 'tool' && item.target === name);
  const moduleRule = overrides.find((item) => item.scope === 'module' && item.target === group);
  const reading = name === 'task_schedule' && args?.action === 'list';
  const direct = approvalGate({ name, gated, mode, rule, sessionOpen, reading }) === 'allow';
  const source = tool?.scope ?? moduleRule?.scope ?? (rule ? 'channel' : 'mode');
  const base = CHANNEL_LEVEL[rule] ?? (direct || mode === 'full' ? 'always_allow' : 'needs_approval');
  const manual = requiresManual(spec, channel, args);
  const requested = tool?.level ?? moduleRule?.level ?? base;
  const level = manual && requested !== 'blocked' ? 'needs_approval' : requested;
  return { level, source, group, channel, manual, mode, direct, base, rule };
}

function reviewRisk(call, { granted, resources, risk }) {
  if (granted === false) return { decision: 'deny', reason: 'Recurso sin autorización' };
  if (risk && risk !== 'low') return { decision: 'escalate', reason: 'Riesgo señalado por la guarda' };
  if (['drafts_list', 'templates_catalog', 'templates_list', 'artifacts_list'].includes(call.name)) {
    return { decision: 'allow', reason: 'Consulta local sin efectos externos' };
  }
  if (['fs_read', 'file_read'].includes(call.name) && granted === true) {
    return { decision: 'allow', reason: 'Lectura de un archivo autorizado' };
  }
  const args = call.arguments || {};
  const target = resources?.length === 1 && resources[0];
  if (
    call.name === 'fs_write' &&
    target?.exists === false &&
    /\.txt$/i.test(target.path) &&
    !args.overwrite &&
    typeof args.content === 'string' &&
    args.content.length <= 16384
  ) {
    return { decision: 'allow', reason: 'Archivo de texto nuevo en ubicación autorizada' };
  }
  return { decision: 'escalate', reason: 'No se pudo confirmar una operación de bajo riesgo' };
}

module.exports = {
  reviewRisk,
  validateToolRules,
  resolvePermission,
  NEVER_AUTO_APPROVE,
  UI_ACTION_TOOLS,
  DESKTOP_ACTION_TOOLS,
};
