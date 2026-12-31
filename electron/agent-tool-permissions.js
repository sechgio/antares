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
const POWERSHELL_COMMANDS = new Set(['shell_run', 'shell_job_start']);
const NEVER_AUTO_APPROVE = new Set([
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

function isRoutineQuery(spec, channel, args, mode) {
  if (spec.gated !== false || !['auto', 'full'].includes(mode)) return false;
  if (channel === 'terminal' && spec.kind === 'backend' && spec.module === 'computer') {
    return spec.name === 'shell_job_status' || spec.name === 'shell_output';
  }
  if (channel !== 'other' || spec.kind !== 'meta' || spec.module !== 'agent') return false;
  if (spec.name === 'wait_event') return ['time', 'file', 'shell_job', 'autoimg_operation'].includes(args?.kind);
  return spec.name === 'tools_load' || spec.name === 'mcp_search';
}

function requiresManualChannel(spec, channel, args, mode) {
  if (mode === 'full' && channel === 'other' && spec.name === 'script_run' &&
      spec.kind === 'native' && spec.module === 'agent' && spec.gated === false &&
      !spec.mcp_server_id && !spec.mcp_server && !spec.mcp_tool) return false;
  if (POWERSHELL_COMMANDS.has(spec.name)) {
    return mode !== 'full' || channel !== 'terminal' || spec.kind !== 'backend' ||
      spec.module !== 'computer' || spec.gated !== true || Boolean(spec.mcp_server_id || spec.mcp_server || spec.mcp_tool);
  }
  const internalPlan =
    channel === 'other' && spec.module === 'plan' && !spec.gated && INTERNAL_PLAN_TOOLS.has(spec.name);
  const skillRead =
    channel === 'other' && spec.kind === 'backend' && spec.module === 'agent' && spec.gated === false &&
    (spec.name === 'skills_list' || spec.name === 'skills_read');
  return MANUAL_CHANNELS.has(channel) && !internalPlan && !skillRead && !isRoutineQuery(spec, channel, args, mode);
}

function requiresManual(spec, channel, args, mode) {
  if (spec.name === 'task_schedule' && args?.action === 'create') return true;
  if (NEVER_AUTO_APPROVE.has(spec.name) || requiresManualChannel(spec, channel, args, mode)) return true;
  return sensitiveName(spec.name) || sensitiveName(spec.mcp_tool) || sensitiveArgs(args);
}

function channelRule(spec, channel, session, globalRules) {
  const local = session.approval_rules?.[channel];
  const global = globalRules[channel];
  if (channel === 'files' && spec.kind === 'backend' && spec.module === 'computer' && spec.gated === false &&
      ['fs_list', 'fs_read', 'fs_search'].includes(spec.name)) {
    return [local, global].find((rule) => rule && rule !== 'ask');
  }
  return local ?? global;
}

function resolvePermission(spec, session, globalRules = {}, args, sessionOpen = false) {
  const { name, gated } = spec;
  const mode = session.permission_mode || 'auto';
  const channel = spec.channel || channelFor(name, spec.module);
  const global = globalRules[channel];
  const local = channelRule(spec, channel, session, globalRules);
  const globalRule = global === 'deny' || global === 'ask' ? global : undefined;
  const rule = local === 'deny' ? 'deny' : globalRule ?? local;
  const group = permissionGroup(spec);
  const overrides = session.tool_rules ?? [];
  const tool = overrides.find((item) => item.scope === 'tool' && item.target === name);
  const moduleRule = overrides.find((item) => item.scope === 'module' && item.target === group);
  const reading = name === 'task_schedule' && args?.action === 'list';
  const direct = approvalGate({ name, gated, mode, rule, sessionOpen, reading }) === 'allow';
  const restricted = globalRule && (globalRule === 'deny' || (tool ?? moduleRule)?.level !== 'blocked');
  const source = restricted ? 'channel' : tool?.scope ?? moduleRule?.scope ?? (rule ? 'channel' : 'mode');
  const base = CHANNEL_LEVEL[rule] ?? (direct || mode === 'full' ? 'always_allow' : 'needs_approval');
  const manual = requiresManual(spec, channel, args, mode);
  const requested = restricted ? base : tool?.level ?? moduleRule?.level ?? base;
  const level = manual && requested !== 'blocked' ? 'needs_approval' : requested;
  return { level, source, ...(globalRule ? { globalRule } : {}), group, channel, manual, mode, direct, base, rule };
}

function permissionLabel(policy, scoped) {
  if (scoped?.decision === 'ask') return 'Regla de alcance · preguntar';
  if (policy.globalRule && policy.source === 'channel') return 'Regla global del canal · preguntar';
  if (policy.manual) return 'Confirmación individual obligatoria';
  return { tool: 'Regla de la herramienta', module: 'Regla del módulo', channel: 'Regla del canal',
    mode: 'Modo de permisos del chat' }[policy.source];
}

function temporaryAllowed(policy, scoped) {
  return !policy.manual && policy.mode !== 'ask' && policy.source === 'mode' && !scoped &&
    policy.level === 'needs_approval' && ['files', 'desktop'].includes(policy.channel);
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
  permissionLabel, temporaryAllowed, reviewRisk,
  validateToolRules,
  resolvePermission,
  NEVER_AUTO_APPROVE,
  UI_ACTION_TOOLS,
  DESKTOP_ACTION_TOOLS,
};
