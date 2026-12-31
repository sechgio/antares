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

function approvalMessage(method, fileWrite) {
  if (method === 'script_run') return '¿Ejecutar este script de solo lectura?';
  if (method === 'shell_run') return '¿Ejecutar este comando de PowerShell?';
  if (method === 'shell_job_start') return '¿Ejecutar este comando de PowerShell en segundo plano?';
  if (method === 'mail_send') return '¿Enviar este correo?';
  if (fileWrite) return method === 'fs_edit'
    ? '¿Permitir que el agente edite este archivo?'
    : '¿Permitir que el agente escriba este archivo?';
  return `¿Permitir que el agente ejecute ${method}?`;
}

function approvalDialogOptions(approval, params, mail, fileWrite) {
  const { remember, grant_app, rule } = params;
  const { params: effect, context } = approval;
  const filePath = fileWrite ? approval.resources?.[0]?.path || effect?.path : effect?.path;
  const detail = [effect?.command, filePath, context?.page_url, context?.computer?.app, ...httpApprovalDetail(approval)]
    .filter((value) => typeof value === 'string' && value)
    .map((value) => JSON.stringify(value))
    .join('\n');
  if (detail.length > 1800) throw new Error('La acción supera el límite de la revisión');
  const scope = params.temporary
    ? 'Permitir durante 15 minutos en este chat · ' + approval.method + ' · ' + approval.temporary_scope
    : fileWrite && rule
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
    message: approvalMessage(approval.method, fileWrite),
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

function reviewedMessage(approval, message) {
  if (approval.method === 'mail_send') {
    const mail_draft = require('./agent-mail').editDraft(approval.context.mail_draft, message);
    return { params: { draft_id: approval.params.draft_id, reviewed_message: message },
      context: { ...approval.context, mail_draft } };
  }
  if (approval.method !== 'slack_post' || typeof message.channel !== 'string' || typeof message.text !== 'string')
    throw new Error('Mensaje no válido');
  return { params: { channel: message.channel, text: message.text }, context: approval.context };
}

function reviewFiles(approval, selected, options) {
  const items = [approval, ...approval.batch];
  const files = items.filter(item => selected.includes(item.call_id));
  if (!files.length || files.length !== selected.length) throw new Error('Selección de archivos no válida');
  options.message = `¿Confirmar cambios en ${files.length} de ${items.length} archivos?`;
  options.detail = files.map(item => JSON.stringify(item.resources[0].path) + '\n' +
    (item.params.content ?? JSON.stringify(item.params))).join('\n\n');
}

function prepareApproval(approval, params) {
  const { approval_id, remember, grant_app, channel, rule } = params;
  if ((channel !== undefined || rule !== undefined) && (channel !== approval.channel || rule !== 'allow')) {
    throw new Error('La regla no coincide con la aprobación pendiente');
  }
  const { temporary, selected, message } = params;
  const decision = { approval_id, ...(remember && { remember }), ...(grant_app && { grant_app }),
    ...(channel && { channel, rule }) };
  if (temporary) {
    if (!approval.temporary_scope || approval.manual_only || selected || remember || rule || grant_app)
      throw new Error('La acción no admite un permiso temporal');
    decision.temporary = true;
  }
  if (message) decision.revision = reviewedMessage(approval, message);
  const reviewed = { ...approval, ...decision.revision };
  const mail = approval.method === 'mail_send' ? reviewed.context?.mail_draft : null;
  if (approval.method === 'mail_send' && (!mail || remember || grant_app || rule !== undefined || channel !== undefined)) {
    throw new Error('El envío de correo requiere una aprobación individual del borrador');
  }
  const fileWrite = approval.channel === 'files' && ['fs_write', 'fs_edit'].includes(approval.method);
  const options = approvalDialogOptions(reviewed, params, mail, fileWrite);
  if (approval.method === 'slack_post') {
    if (rule || remember || grant_app) throw new Error('Slack requiere aprobación individual');
    options.message = '¿Publicar este mensaje en Slack?';
    options.detail = [reviewed.context.account, reviewed.params.channel, reviewed.params.text].join('\n');
  }
  if (temporary) options.buttons[0] = 'Permitir durante 15 minutos';
  if (fileWrite && !selected) options.detail += '\n\n' + (approval.params.content ?? JSON.stringify(approval.params));
  if (selected) {
    if (!fileWrite || !approval.batch?.length || rule || remember || grant_app) throw new Error('Grupo de archivos no válido');
    reviewFiles(approval, selected, options);
    decision.selected = selected;
    decision.excludeFirst = !selected.includes(approval.call_id);
  }
  return { decision, options };
}

async function _approveAgentAction(input, handler) {
  const params = { ...input };
  const { approval_id, remember, grant_app } = params;
  if (typeof approval_id !== 'string' || !approval_id ||
      (remember !== undefined && typeof remember !== 'boolean') ||
      (grant_app !== undefined && typeof grant_app !== 'boolean')) {
    throw new Error('Aprobación no válida');
  }
  if (_agentApprovalInFlight) throw new Error('Ya hay una confirmación del agente pendiente');
  _agentApprovalInFlight = true;
  try {
    const { _callBackend } = require('./ipc-router');
    const { approval } = await _callBackend('agent_internal_approval_status', { approval_id });
    if (!approval || approval.status !== 'pending') throw new Error('La aprobación ya no está pendiente');
    const { decision, options } = prepareApproval(approval, params);
    const win = require('./window-manager').getMainWindow();
    const { response } = await require('./confirmation-bar').confirmInApp(win, options);
    if (response !== 0) throw new Error('Aprobación cancelada');
    return await handler(decision);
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

function saveEmbeddings(input) {
  return require('./agent-action-review').reviewAction('agent_embeddings_set', input, (settings) => {
    const win = require('./window-manager').getMainWindow();
    if (!win || win.isDestroyed()) throw new Error('La ventana del agente no está disponible');
    const handle = win.getNativeWindowHandle();
    const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE();
    return require('./ipc-router')._callBackend('agent_internal_embeddings_set', { ...settings, parent: String(hwnd) });
  });
}

const windowActions = {
  agent_embeddings_set: saveEmbeddings,
  agent_link_preview: ({ url }) => require('./agent-link-preview').linkPreview(url),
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
  return require('./agent-action-review').reviewAction(method, input, handler);
}

function pageDocument({ page, size }) {
  const markdown = typeof page.markdown === 'string' ? page.markdown : undefined;
  const summary = page.summary || markdown?.split('\n').find(line => line.trim() && !line.startsWith('#'))
    || (page.rows?.length ? `${page.rows.length} filas · ${page.columns.length} columnas` : undefined);
  return { markdown, size, summary: summary?.slice(0, 220) };
}

async function artifactAction(params) {
  await require('./agent-runtime').open();
  await require('./agent-shared').requireSession(String(params.session_id || ''));
  const { _callBackend } = require('./ipc-router');
  if (params.action === 'save_living_ui') {
    const { artifact } = await _callBackend('agent_internal_artifact_action', params);
    return { saved_id: artifact.id };
  }
  if (['review', 'versions', 'restore', 'revision_detail', 'save_markdown', 'save_design_adjustments'].includes(params.action))
    return _callBackend('agent_internal_artifact_action', params);
  const file = await _callBackend('agent_internal_artifact_action', { ...params, action: 'file' });
  if (file.page) {
    const document = pageDocument(file);
    if (params.action === 'preview') return { ...document, html: require('./agent-pages').preview(file.page, params.color_scheme), sha256: file.sha256 };
    if (params.action === 'embed') return { ...document, url: await require('./agent-preview').embedPage(file.page, params.color_scheme),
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
