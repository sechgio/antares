'use strict';

const { approvalGate, autoApprovalSource, MANUAL_ONLY } = require('./agent-policy-engine');
const { NEVER_AUTO_APPROVE } = require('./agent-tool-gating');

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

function policyPreview({ mode, sampleActions = [...SAMPLES.keys()] }) {
  return sampleActions.map((action) => {
    const sample = SAMPLES.get(action);
    if (!sample) throw new Error('Ejemplo de permiso desconocido');
    const { name = action, label, gated = true, rule } = sample;
    const neverAutoApprove = NEVER_AUTO_APPROVE.has(name);
    const manualOnly = MANUAL_ONLY.has(name);
    const gate = approvalGate({ name, gated, mode, rule });
    const autoSource =
      gate === 'review' && autoApprovalSource({ mode, rule, neverAutoApprove, webAllowed: () => false });
    const decision = gate === 'review' ? (autoSource && !manualOnly ? 'allow' : 'ask') : gate;
    return { action, label, decision, alwaysAsk: decision === 'ask' && (neverAutoApprove || manualOnly) };
  });
}

module.exports = { policyPreview };
