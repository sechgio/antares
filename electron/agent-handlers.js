'use strict';

const { FORBIDDEN_FALLBACK_EXTENSIONS } = require('./ipc-file-policy');

let _agentApprovalInFlight = false;

function credentialApprovalDialog(approval, { remember, grant_app, rule, channel }) {
  if (approval.method !== 'lease_issue') return {};
  if (remember || grant_app || rule !== undefined || channel !== undefined) {
    throw new Error('El pase requiere confirmar el secreto y su host');
  }
  const { secret_name, host, scope, ttl_minutes } = approval.params;
  return {
    message: '¿Permitir el uso de este secreto?',
    detail: [secret_name, host, scope, `Hasta ${ttl_minutes} minutos en este encargo`,
      'Antares recordará tu aprobación para este secreto y host.'].join('\n'),
  };
}

function httpApprovalDetail(approval) {
  if (approval.method !== 'http_request') return [];
  const { method, url, json_body } = approval.params;
  return [`${method} ${url}`, json_body];
}

function approvalDialogOptions(approval, params, mail, fileWrite) {
  const { remember, grant_app, rule } = params;
  const { params: effect, context } = approval;
  const filePath = fileWrite ? approval.resources?.[0]?.path || effect?.path : effect?.path;
  const detail = [effect?.command, filePath, context?.page_url, context?.computer?.app, ...httpApprovalDetail(approval)]
    .filter((value) => typeof value === 'string' && value)
    .map((value) => JSON.stringify(value))
    .join('\n');
  if (detail.length > 1800) throw new Error('La acción supera el tamaño del diálogo de aprobación');
  const scope = fileWrite && rule
    ? 'Se permitirá esta acción y las siguientes del canal Archivos en esta conversación, dentro de las ubicaciones autorizadas.'
    : remember || grant_app || rule
    ? `La decisión también puede guardar un permiso para futuras acciones del canal ${approval.channel}.`
    : 'La decisión solo se aplica a esta solicitud.';
  return {
    type: 'warning',
    buttons: [fileWrite ? (rule ? 'Permitir archivos en este chat' : 'Permitir una vez') : 'Aprobar', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Aprobar acción del agente',
    message: mail ? '¿Enviar este correo?' : fileWrite
      ? (approval.method === 'fs_edit' ? '¿Permitir que el agente edite este archivo?' : '¿Permitir que el agente escriba este archivo?')
      : `¿Permitir que el agente ejecute ${approval.method}?`,
    detail: mail
      ? [
          'Cuenta: ' + mail.account, 'Para: ' + mail.to.join(', '), 'Cc: ' + mail.cc.join(', '),
          'Cco: ' + mail.bcc.join(', '), 'Asunto: ' + mail.subject, '', mail.body, '',
          'Adjuntos: ' + (mail.attachments.map(({ name }) => name).join(', ') || 'Ninguno'),
          'SHA-256: ' + mail.sha256,
        ].join('\n')
      : detail ? `${detail}\n\n${scope}` : scope,
    ...credentialApprovalDialog(approval, params),
  };
}

async function _approveAgentAction(params, handler) {
  const { approval_id, remember, grant_app, channel, rule } = params;
  if (typeof approval_id !== 'string' || !approval_id ||
      (remember !== undefined && typeof remember !== 'boolean') ||
      (grant_app !== undefined && typeof grant_app !== 'boolean')) {
    throw new Error('Aprobación no válida');
  }
  if (_agentApprovalInFlight) throw new Error('Ya hay una confirmación del agente abierta');
  _agentApprovalInFlight = true;
  try {
    const { _callBackend } = require('./ipc-router');
    const { approval } = await _callBackend('agent_internal_approval_status', { approval_id });
    if (!approval || approval.status !== 'pending') throw new Error('La aprobación ya no está pendiente');
    if ((channel !== undefined || rule !== undefined) && (channel !== approval.channel || rule !== 'allow')) {
      throw new Error('La regla no coincide con la aprobación pendiente');
    }
    const mail = approval.method === 'mail_send' ? approval.context?.mail_draft : null;
    if (approval.method === 'mail_send' && (!mail || remember || grant_app || rule !== undefined || channel !== undefined)) {
      throw new Error('El envío de correo requiere una aprobación individual del borrador');
    }
    const fileWrite = approval.channel === 'files' && ['fs_write', 'fs_edit'].includes(approval.method);
    const options = approvalDialogOptions(approval, params, mail, fileWrite);
    const { dialog } = require('electron');
    const win = require('./window-manager').getMainWindow();
    const { response } = fileWrite && process.platform === 'win32'
      ? await require('./agent-file-confirmation').confirmAgentFile(win, approval_id, options)
      : await dialog.showMessageBox(win, options);
    if (response !== 0) throw new Error('Aprobación cancelada');
    return await handler(params);
  } finally {
    _agentApprovalInFlight = false;
  }
}

async function credentialsAction(input) {
  await require('./agent-runtime').open();
  const session = await require('./agent-shared').requireSession(input.session_id);
  const { _callBackend } = require('./ipc-router');
  if (input.action === 'save') {
    const win = require('./window-manager').getMainWindow();
    if (process.platform !== 'win32' || !win || win.isDestroyed()) throw new Error('El diálogo de claves requiere una ventana de Windows');
    const parent = win.getNativeWindowHandle();
    const hwnd = parent.length === 8 ? parent.readBigUInt64LE() : BigInt(parent.readUInt32LE());
    return _callBackend('agent_internal_credential_save', {
      secret_name: input.secret_name, hosts: input.hosts, parent: hwnd.toString(),
    });
  }
  if (input.action !== 'revoke') throw new Error('Acción de pases no disponible');
  return _callBackend('agent_internal_lease', { action: 'revoke', session_id: session.id, id: input.id });
}

const windowActions = {
  agent_browser: (params) => require('./agent-browser').browserAction(params),
  agent_credentials: credentialsAction,
  agent_file_approval_card: (params) => require('./agent-file-approval-card').fileApprovalCard(params),
};

async function handleAgentCall(method, params) {
  const input = params || {};
  if (method === 'agent_policy_preview') {
    return require('./agent-policy-preview').policyPreview(input);
  }
  if (method === 'agent_tasks_save' && input.apps !== undefined) {
    throw new Error('La lista de aplicaciones desatendidas requiere la aprobación del encargo');
  }
  if (method === 'agent_artifact_action') {
    return await artifactAction(input);
  }
  if (method === 'agent_renderer_result') {
    return require('./agent-renderer-tools').acceptRendererResult(input);
  }
  if (Object.hasOwn(windowActions, method)) {
    return await windowActions[method](input);
  }
  const runtime = require('./agent-runtime');
  await runtime.open();
  const handler = runtime.handlers[method];
  if (!handler) throw new Error(`Método de agente no soportado: ${method}`);
  if (method === 'agent_approve') return await _approveAgentAction(input, handler);
  return await handler(input);
}

async function artifactAction(params) {
  await require('./agent-runtime').open();
  await require('./agent-shared').requireSession(String(params.session_id || ''));
  const { _callBackend } = require('./ipc-router');
  if (params.action === 'save_living_ui') {
    const { artifact } = await _callBackend('agent_internal_artifact_action', params);
    return { saved_id: artifact.id };
  }
  if (['review', 'versions', 'restore', 'save_design_adjustments'].includes(params.action))
    return _callBackend('agent_internal_artifact_action', params);
  const file = await _callBackend('agent_internal_artifact_action', { ...params, action: 'file' });
  if (file.page) {
    if (params.action === 'preview') return { html: require('./agent-pages').preview(file.page, params.color_scheme), sha256: file.sha256 };
    if (params.action === 'embed') return { url: await require('./agent-preview').embedPage(file.page, params.color_scheme),
      ...(file.page.living_ui ? { code: { html: file.page.html, script: file.page.script } } : {}),
      sha256: file.sha256, ...(typeof file.design_current === 'boolean' ? { design_current: file.design_current } : {}) };
    if (params.action !== 'open') throw new Error('Las páginas interactivas se abren dentro de Agent');
    await require('./agent-browser').openPage(file.page, params.color_scheme);
    return { opened: true };
  }
  if (params.action === 'preview') return _callBackend('agent_internal_artifact_action', params);
  if (['open', 'open_in_browser'].includes(params.action)) return openArtifact(params, file);
  let method;
  let args;
  if (params.action === 'save') {
    const { dialog } = require('electron');
    const win = require('./window-manager').getMainWindow();
    const imageExtension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[file.mime];
    const choice = await dialog.showSaveDialog(win, { title: imageExtension ? 'Guardar imagen' : 'Guardar PDF revisado', defaultPath: file.name,
      filters: [{ name: imageExtension ? 'Imagen' : 'PDF', extensions: [imageExtension || 'pdf'] }] });
    if (choice.canceled || !choice.filePath) return { cancelled: true };
    const path = require('node:path');
    method = 'drafts_save';
    args = { name: path.basename(file.path), destination_folder: path.dirname(choice.filePath),
      filename: path.basename(choice.filePath), overwrite: require('node:fs').existsSync(choice.filePath) };
  } else if (params.action === 'print') {
    method = 'artifact_print';
    args = { artifact_id: params.artifact_id, file_index: params.file_index || 0, sha256: file.sha256,
      printer_name: params.printer_name, copies: params.copies ?? 1, pages: params.pages || '',
      duplex: params.duplex || 'none', quality: params.quality || 'normal' };
  } else throw new Error('Acción de artefacto no disponible');
  return _callBackend('agent_internal_artifact_effect', { session_id: params.session_id,
    call_id: `artifact-${String(params.request_id || require('node:crypto').randomUUID()).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100)}`, method, params: args });
}

async function openArtifact(params, file) {
  const extension = require('node:path').extname(file.path).toLowerCase();
  if (params.action === 'open_in_browser') {
    if (extension !== '.pdf' || file.mime) throw new Error('La vista del navegador requiere un PDF');
    if (!params.sha256 || params.sha256 !== file.sha256) throw new Error('El PDF cambió; vuelve a abrirlo desde el chat');
    await require('./agent-browser').openDocument(file.path, file.sha256);
  } else {
    if (FORBIDDEN_FALLBACK_EXTENSIONS.has(extension)) {
      throw new Error(`Antares no abre artefactos ejecutables (${extension}); ábrelo tú desde el Explorador`);
    }
    const error = await require('electron').shell.openPath(file.path);
    if (error) throw new Error(error);
  }
  return { opened: true };
}

module.exports = { handleAgentCall };
