'use strict';

const { NEVER_AUTO_APPROVE, resolvePermission } = require('./agent-tool-permissions');
const { shared } = require('./agent-shared');

const SAMPLES = new Map([
  ['fs_read', { label: 'Leer un archivo autorizado', gated: false }],
  ['web_open', { label: 'Abrir una página pública', gated: false }],
  ['web_click', { label: 'Hacer clic en una página web' }],
  ['fs_write', { label: 'Escribir un archivo' }],
  ['shell_run', { label: 'Ejecutar un comando de PowerShell' }],
  [
    'terminal_denied',
    { label: 'Ejecutar un comando con el canal Terminal bloqueado', name: 'shell_run', rule: 'deny' },
  ],
  ['mail_send', { label: 'Enviar un correo' }],
  ['slack_post', { label: 'Publicar un mensaje en Slack' }],
  ['skill_create', { label: 'Crear una habilidad' }],
  ['computer_use_action', { label: 'Actuar en una aplicación' }],
  ['cua_launch_app', { label: 'Iniciar una aplicación' }],
  ['cua_click', { label: 'Hacer clic en un control de una aplicación' }],
  ['cua_drag', { label: 'Arrastrar dentro de una aplicación' }],
  ['cua_scroll', { label: 'Desplazarse dentro de una aplicación' }],
  ['cua_type_text', { label: 'Escribir texto en una aplicación' }],
  ['cua_press_key', { label: 'Pulsar una tecla en una aplicación' }],
  ['cua_hotkey', { label: 'Usar un atajo en una aplicación' }],
  ['cua_set_value', { label: 'Cambiar el valor de un control' }],
  ['cua_invoke_menu', { label: 'Activar una opción de menú' }],
  ['cua_bring_to_front', { label: 'Traer una aplicación al frente' }],
  ['desktop_click', { label: 'Hacer clic por coordenadas en el escritorio' }],
  ['desktop_type', { label: 'Escribir texto en el escritorio' }],
  ['desktop_key', { label: 'Enviar una tecla o un atajo al escritorio' }],
  ['desktop_scroll', { label: 'Desplazar por coordenadas en el escritorio' }],
  ['desktop_launch', { label: 'Abrir un programa desde el escritorio' }],
  ['desktop_focus', { label: 'Enfocar una ventana del escritorio' }],
]);

function policyPreview({ mode, session = {}, globalRules = shared.globalRules, sampleActions = [...SAMPLES.keys()] }) {
  return sampleActions.map((action) => {
    const sample = SAMPLES.get(action);
    if (!sample) throw new Error('Ejemplo de permiso desconocido');
    const { name = action, label, gated = true, rule } = sample;
    const spec = shared.toolSpecs.get(name) ?? {
      name, gated, module: 'computer', kind: name.startsWith('web_') ? 'native' : 'backend',
    };
    const policy = resolvePermission(spec, { ...session, permission_mode: mode },
      rule ? { ...globalRules, terminal: rule } : globalRules);
    const decision = policy.level === 'always_allow' ? 'allow' : policy.level === 'blocked' || mode === 'full' ? 'block' : 'ask';
    const global = !rule && policy.globalRule && policy.source === 'channel';
    return { action, label, decision, ...(global ? { ruleLabel: 'Regla global del canal' } : {}), alwaysAsk: decision === 'ask' && NEVER_AUTO_APPROVE.has(name) };
  });
}

module.exports = { policyPreview };
