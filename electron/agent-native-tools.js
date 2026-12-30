'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SCRIPT_TOOL, SCRIPT_MAX_CHARS, MAX_OUTPUT_CHARS } = require('./agent-script');
const leaseHttp = require('./agent-http');

const OBJECT = { type: 'object', properties: {} };
const FOLDER = {
  type: 'object',
  properties: { folder_id: { type: 'string', description: 'ID o URL de la carpeta de Drive' } },
  required: ['folder_id'],
};
const RANGE = {
  type: 'object',
  properties: { range: { type: 'string', description: 'Rango A1 permitido de la hoja de AutoIMG' } },
  required: ['range'],
};
const RANGE_VALUES = {
  type: 'object',
  properties: {
    range: { type: 'string', description: 'Rango A1 permitido de la hoja de AutoIMG' },
    values: { type: 'array', items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } }, description: 'Filas de valores' },
  },
  required: ['range', 'values'],
};
const FORCE = { type: 'object', properties: { force: { type: 'boolean' } } };

const AUTOIMG_READS = {
  autoimg_status: ['Consultar el estado de AutoIMG', OBJECT],
  autoimg_operation_status: ['Consultar la operación en curso de AutoIMG', OBJECT],
  autoimg_drive_status: ['Consultar la conexión de AutoIMG con Drive', OBJECT],
  autoimg_sheets_auth_status: ['Consultar la cuenta de Google de AutoIMG', OBJECT],
  autoimg_sheets_get_config: ['Consultar la hoja configurada en AutoIMG', OBJECT],
  autoimg_sheets_read_range: ['Leer un rango de la hoja de AutoIMG', RANGE],
  autoimg_folders_list: ['Listar las carpetas vigiladas por AutoIMG', FORCE],
  autoimg_drive_list_folder: ['Listar los archivos de una carpeta de Drive', FOLDER],
  autoimg_drive_verify_folder: ['Verificar una carpeta de Drive', FOLDER],
  autoimg_drive_folder_preview: ['Previsualizar una carpeta de Drive', FOLDER],
  autoimg_drive_scan_nis: ['Buscar NIS en una carpeta de Drive', {
    type: 'object',
    properties: { folder_id: { type: 'string' }, folder_name: { type: 'string' } },
    required: ['folder_id'],
  }],
  autoimg_arrastre_list: ['Listar el arrastre de AutoIMG', FORCE],
  autoimg_logs_list: ['Listar el registro de AutoIMG', FORCE],
  autoimg_rename_dest_config: ['Consultar el destino de renombrado de AutoIMG', OBJECT],
};

const AUTOIMG_EFFECTS = {
  autoimg_sheets_write_range: ['Escribir un rango de la hoja de AutoIMG', RANGE_VALUES],
  autoimg_sheets_append_row: ['Añadir filas a la hoja de AutoIMG', RANGE_VALUES],
  autoimg_scan_all: ['Escanear todas las carpetas de AutoIMG', OBJECT],
  autoimg_scan_and_sync: ['Escanear y sincronizar AutoIMG con la hoja', OBJECT],
  autoimg_sync_to_sheet: ['Sincronizar AutoIMG hacia la hoja', OBJECT],
  autoimg_sync_from_sheet: ['Sincronizar AutoIMG desde la hoja', OBJECT],
  autoimg_rename_export: ['Renombrar y exportar imágenes a una carpeta de Drive', {
    type: 'object',
    properties: { dest_folder_id: { type: 'string' }, only_completos: { type: 'boolean' } },
    required: ['dest_folder_id'],
  }],
  autoimg_folders_add: ['Añadir una carpeta vigilada a AutoIMG', {
    type: 'object',
    properties: { folder_id: { type: 'string' }, name: { type: 'string' } },
    required: ['folder_id'],
  }],
  autoimg_folders_remove: ['Quitar una carpeta vigilada de AutoIMG', FOLDER],
  autoimg_folders_toggle: ['Activar o pausar una carpeta de AutoIMG', {
    type: 'object',
    properties: { folder_id: { type: 'string' }, enabled: { type: 'boolean' } },
    required: ['folder_id', 'enabled'],
  }],
  autoimg_cancel_operation: ['Cancelar la operación en curso de AutoIMG', OBJECT],
};

const REPORT_EXPORTS = {
  technical_reports_export_pdf: {
    module: 'technicalReports', label: 'Informes técnicos', single: 'technical_reports_render_html',
    consolidated: 'technical_reports_render_consolidated_html', idsKey: 'report_ids',
  },
  informes_v2_export_pdf: {
    module: 'informesV2', label: 'Informes v2', single: 'informes_v2_render_html',
    consolidated: 'informes_v2_render_consolidated_html', idsKey: 'report_ids',
  },
  fichas_tecnicas_export_pdf: {
    module: 'fichasTecnicas', label: 'Fichas Técnicas', single: 'fichas_tecnicas_render_html',
    consolidated: 'fichas_tecnicas_render_consolidated_html', idsKey: 'ficha_ids',
  },
};
const EXPORT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Registro a exportar en un PDF individual' },
    ids: { type: 'array', items: { type: 'string' }, description: 'Registros del consolidado; vacío = todos' },
    filename: { type: 'string', description: 'Nombre del PDF en los borradores' },
  },
  required: ['filename'],
};

const ID_SCHEMA = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
const RENDERER_TOOLS = {
  padron_describe: ['padron', 'Consultar campos y formatos de Padrones', OBJECT, false],
  padron_export_pdf: ['padron', 'Generar un PDF de Padrones con sus posiciones y folios', {
    type: 'object', properties: { filename: { type: 'string' }, header: { type: 'object' },
      rows: { type: 'array', maxItems: 10000, items: { type: 'object' } },
      format: { type: 'string', enum: ['service-interruption', 'volante-lurigancho', 'volanteo-lurigancho-v2', 'water-cut-notice'] },
      orientation: { type: 'string', enum: ['landscape', 'portrait'] }, folio_start: { type: 'integer', minimum: 1 } },
    required: ['filename', 'header', 'rows'],
  }, false],
  volantes_describe: ['volantes', 'Consultar campos y formatos de Volantes', OBJECT, false],
  volantes_export_pdf: ['volantes', 'Generar un PDF de Volantes con su motor actual', {
    type: 'object', properties: { filename: { type: 'string' }, rows: { type: 'array', maxItems: 200, items: { type: 'object' } },
      layout: { type: 'string', enum: ['2-up', '3-up'] } }, required: ['filename', 'rows'],
  }, false],
  document_generate: ['documents', 'Generar un PDF con la plantilla y su motor RGB o CMYK', null, false],
  canvas_fill_fields: ['canvas', 'Completar campos de Canvas comprobando el editor y la revisión', null, true],
  canvas_apply_layers: ['canvas', 'Maquetar capas y campos de Canvas con revisión, geometría en mm y resultado verificable', null, true],
  espacios_list: ['espacios', 'Listar Espacios accesibles en la sesión actual', OBJECT, false],
  espacios_projects: ['espacios', 'Listar proyectos de un Espacio', ID_SCHEMA, false],
  espacios_tasks: ['espacios', 'Listar tareas de un proyecto', ID_SCHEMA, false],
  espacios_task_get: ['espacios', 'Consultar una tarea', ID_SCHEMA, false],
  espacios_task_comments: ['espacios', 'Consultar comentarios de una tarea', ID_SCHEMA, false],
  espacios_task_activity: ['espacios', 'Consultar actividad de una tarea', ID_SCHEMA, false],
  espacios_members: ['espacios', 'Consultar miembros del equipo', OBJECT, false],
  espacios_columns: ['espacios', 'Consultar columnas de un proyecto e inicializarlas si faltan', ID_SCHEMA, true],
  espacios_my_tasks: ['espacios', 'Consultar mis tareas', OBJECT, false],
  espacios_my_task_origins: ['espacios', 'Consultar los proyectos de mis tareas', OBJECT, false],
};
const SPACE_INPUTS = {
  espacio: { name: { type: 'string' }, color: { type: ['string', 'null'] } },
  proyecto: { name: { type: 'string' }, color: { type: ['string', 'null'] }, is_favorite: { type: 'boolean' } },
  column: { name: { type: 'string' }, color: { type: 'string' }, sort_order: { type: 'number' }, is_done: { type: 'boolean' } },
  tarea: { title: { type: 'string' }, description: { type: ['string', 'null'] }, status: { type: 'string' },
    priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] }, assignee_id: { type: ['string', 'null'] },
    start_date: { type: ['string', 'null'] }, due_date: { type: ['string', 'null'] }, sort_order: { type: 'number' } },
};
for (const [kind, properties] of Object.entries(SPACE_INPUTS)) {
  for (const action of ['create', 'update', 'delete']) {
    RENDERER_TOOLS[`espacios_${kind}_${action}`] = ['espacios', `${action === 'create' ? 'Crear' : action === 'update' ? 'Actualizar' : 'Eliminar'} ${kind}`, {
      type: 'object', properties: { id: { type: 'string' }, expected_updated_at: { type: 'string' },
        input: { type: 'object', properties, additionalProperties: false, required: action === 'create' ? [kind === 'tarea' ? 'title' : 'name'] : [] } },
      required: action === 'delete' ? ['id'] : action === 'create' && kind === 'espacio' ? ['input'] : ['id', 'input'],
    }, true];
  }
}
const taskUpdateSchema = RENDERER_TOOLS.espacios_tarea_update[2];
taskUpdateSchema.required.push('expected_updated_at');
taskUpdateSchema.properties.expected_updated_at = {
  type: 'string', minLength: 1,
  description: 'Revisión updated_at devuelta por espacios_task_get; consulta la tarea antes de actualizarla',
};
RENDERER_TOOLS.espacios_comment_create = ['espacios', 'Añadir un comentario a una tarea', {
  type: 'object', properties: { id: { type: 'string' }, body: { type: 'string' } }, required: ['id', 'body'],
}, true];

const CLOUD = {};
for (const service of [require('./google-workspace-service'), require('./microsoft-files-service'),
  require('./gmail-service'), require('./microsoft-mail-service'), require('./agent-mail'), require('./github-service'),
  require('./slack-service')]) {
  for (const name of Object.keys(service.TOOLS)) CLOUD[name] = service;
}

const WEB = require('./agent-browser').TOOLS;
const CUA = require('./agent-cua').TOOLS;
const DESIGN = require('./agent-design-tools').TOOLS;
const SCRIPT_SPEC = {
  name: SCRIPT_TOOL,
  description: 'Agente · script_run (solo lectura): ejecuta Python limitado o JavaScript en un sandbox sin require, process ni red '
    + 'directa, y sin acceso directo a archivos. Solo llama herramientas de lectura habilitadas. En JavaScript usa await tools.call(nombre, '
    + 'argumentos), Promise.all para llamadas independientes, tools.list() para ver el catálogo y return para devolver el resultado. '
    + 'print(...) acumula la salida y el volcado queda en saved_path. En Python usa await call_tool(nombre, dict), '
    + 'tool_catalog y print(). La última expresión devuelve el valor. Ejemplo JS: return (await tools.call("fs_list", {})).file_count.',
  gated: false,
  kind: 'native',
  module: 'agent',
  label: 'Ejecutar un script de solo lectura',
  inputSchema: {
    type: 'object',
    properties: {
      language: { type: 'string', enum: ['javascript', 'python'], description: 'Por defecto javascript' },
      script: { type: 'string', minLength: 1, maxLength: SCRIPT_MAX_CHARS },
      max_output_chars: { type: 'integer', minimum: 100, maximum: MAX_OUTPUT_CHARS,
        description: 'Tope de salida impresa devuelta; el resto queda en el archivo' },
    },
    required: ['script'],
  },
};

function spec(name, [label, schema], gated) {
  return {
    name,
    description: `AutoIMG · ${name} (${gated ? 'efecto: requiere aprobación del usuario' : 'solo lectura'}): ${label}`,
    gated,
    kind: 'native',
    module: 'autoimg',
    label,
    inputSchema: schema,
  };
}

const PROFILE_ONBOARDING_SPEC = {
  name: 'profile_onboarding_save',
  description: 'Agente · profile_onboarding_save (efecto: requiere aprobación del usuario): guarda la identidad acordada del agente y las preferencias estables del usuario en el perfil de esta conversación. Solo úsala durante la presentación inicial o cuando el usuario pida rehacerla, tras mostrar el resumen en el chat; la aprobación del usuario confirma el guardado. No guarda secretos.',
  gated: true,
  kind: 'native',
  module: 'agent',
  label: 'Guardar la identidad y preferencias del agente',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      confirmed: { type: 'boolean', description: 'true; la tarjeta de aprobación de esta herramienta es la confirmación explícita del usuario' },
      identity: {
        type: 'object', additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          role: { type: 'string', minLength: 1, maxLength: 160 },
          tone: { type: 'string', minLength: 1, maxLength: 240 },
          avatar: { type: 'string', maxLength: 32 },
        },
        required: ['name', 'role', 'tone'],
      },
      user: { type: 'string', minLength: 1, maxLength: 4000, description: 'Preferencias estables del usuario para USER.md' },
    },
    required: ['confirmed', 'identity', 'user'],
  },
};
const CONNECTION_RESULTS = {
  gdrive_search: 'Devuelve archivos e IDs para gdrive_get y un token de página.',
  onedrive_search: 'Devuelve archivos e IDs para onedrive_get y la siguiente página.',
  gdrive_get: 'Devuelve la versión. Para el contenido usa gdrive_download.',
  onedrive_get: 'Devuelve eTag. Para el contenido usa onedrive_download.',
  gsheets_metadata: 'Devuelve las pestañas. Para celdas usa gsheets_read.',
  excel_worksheets: 'Devuelve las hojas. Para celdas usa excel_read_range.',
  gsheets_read: 'Devuelve rango y valores. Para modificar usa gsheets_update_range.',
  excel_read_range: 'Devuelve dirección y valores. Para modificar usa excel_update_range.',
  gsheets_update_range: 'Devuelve el rango actualizado. Para filas nuevas usa gsheets_append.',
  gsheets_append: 'Devuelve el resultado de la inserción. Para sustituir usa gsheets_update_range.',
  excel_update_range: 'Devuelve la dirección actualizada. Comprueba el contenido con excel_read_range.',
  github_workflow_runs: 'Devuelve ejecuciones e IDs para github_run_get.',
  github_run_get: 'Devuelve una ejecución. Busca el ID con github_workflow_runs.',
  slack_channels: 'Devuelve canales e IDs para slack_post.',
  slack_post: 'Devuelve canal y marca de tiempo. Busca el destino con slack_channels.',
  gmail_search: 'Para el cuerpo de un mensaje usa gmail_get con el ID devuelto.',
  outlook_search: 'Para el cuerpo de un mensaje usa outlook_get con el ID devuelto.',
  gmail_get: 'Si falta el ID usa gmail_search.',
  outlook_get: 'Si falta el ID usa outlook_search.',
};

function connectionDescription(name, label, gated) {
  if (name === 'mail_draft' || name === 'mail_send') return label;
  const download = name.endsWith('_download');
  const access = gated ? 'efecto: requiere aprobación del usuario' : download ? 'crea un borrador local' : 'solo lectura';
  const detail = CONNECTION_RESULTS[name] || (download ? 'Devuelve el borrador y el origen. Para metadatos usa ' + name.replace('_download', '_get') + '.'
    : name.endsWith('_upload') ? 'Devuelve el archivo y si reemplazó la versión anterior. Verifica el destino antes de repetir.' : '');
  return `Conexiones · ${name} (${access}): ${label}. ${detail}`;
}

function rendererDescription(name, label, gated) {
  if (name.endsWith('_export_pdf') || name === 'document_generate')
    return label + '. Devuelve el PDF en borradores. Usa drafts_save para guardarlo fuera del chat.';
  if (gated) return label + '. Modifica datos con aprobación. Comprueba el estado antes de repetir la acción.';
  if (name.startsWith('espacios_'))
    return label + '. Devuelve los datos de la sesión sin cambios. Para editar una tarea usa espacios_tarea_update.';
  return label + '. Solo lectura. Consulta los campos antes de exportar el PDF.';
}

const SPECS = [
  ...leaseHttp.TOOLS,
  PROFILE_ONBOARDING_SPEC,
  ...Object.entries(AUTOIMG_READS).map(([name, def]) => spec(name, def, false)),
  ...Object.entries(AUTOIMG_EFFECTS).map(([name, def]) => spec(name, def, true)),
  ...Object.entries(REPORT_EXPORTS).map(([name, def]) => ({
    name,
    description: `${def.label} · ${name} (borrador sin aprobación): genera el PDF con el mismo motor de la pantalla`,
    gated: false,
    kind: 'native',
    module: def.module,
    label: `Generar el PDF de ${def.label}`,
    inputSchema: EXPORT_SCHEMA,
  })),
  ...Object.entries(RENDERER_TOOLS).map(([name, [module, label, schema, gated]]) => ({
    name, module, label, gated, kind: 'native', description: rendererDescription(name, label, gated),
    inputSchema: schema || OBJECT, inheritSchema: !schema,
  })),
  ...Object.entries(WEB).map(([name, [label, schema, gated]]) => ({
    name, module: 'computer', label, gated, kind: 'native', inputSchema: schema,
    description: `Navegador · ${name} (${gated ? 'efecto: requiere aprobación del usuario' : 'solo lectura en el navegador aislado del agente'}): ${label}`,
  })),
  ...Object.entries(DESIGN).map(([name, [label, schema]]) => ({
    name, module: 'design', label, gated: false, kind: 'native', inputSchema: schema,
    description: `Design · ${name} (solo lectura): ${label}`,
  })),
  ...[...CUA.values()].map(({ name, label, gated, inputSchema }) => ({
    name, module: 'computer', label, gated, kind: 'native', inputSchema,
    description: `Equipo · ${name} (${gated ? 'efecto: requiere aprobación del usuario' : 'solo lectura'}): ${label}` +
      (name === 'cua_window_state' ? '. Prefiere element_token a coordenadas. Ante suspected_noop vuelve a leer el control antes de reintentar.' : ''),
  })),
  ...Object.entries(CLOUD).map(([name, service]) => {
    const [label, schema, gated] = service.TOOLS[name];
    return { name, module: 'connections', label, gated, kind: 'native', inputSchema: schema, providers: service.PROVIDERS,
      description: connectionDescription(name, label, gated) };
  }),
  SCRIPT_SPEC,
];

function nativeToolSpecs() {
  const { channelFor } = require('./agent-channels');
  return SPECS.map((s) => ({ ...s, channel: channelFor(s.name, s.module) }));
}

async function nativeToolContext(name, sessionId, params = {}, profileId) {
  const selected = SPECS.find((item) => item.name === name);
  if (!selected) throw new Error(`Herramienta nativa no disponible: ${name}`);
  const { createHash } = require('node:crypto');
  const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const context = { tool_version: hash({ policy: 1, spec: selected }) };
  Object.assign(context, leaseHttp.toolContext(name, params));
  if (selected.gated && RENDERER_TOOLS[name] && params && Object.keys(params).length) {
    context.params_digest = hash(params);
  }
  if (name === 'web_download') {
    Object.assign(context, require('./agent-browser').downloadContext(params.url));
  } else if (WEB[name] && selected.gated) {
    const policy = require('./agent-browser-policy');
    const browserContext = await require('./agent-browser').approvalContext(undefined, sessionId, profileId);
    const domain = policy.hostOf(browserContext.page_url);
    Object.assign(context, browserContext, { domain, policy_blocked: policy.isBlocked(domain) });
  }
  if (name === 'web_open') {
    const opening = require('./agent-browser').sessionOpenContext(params);
    if (opening) Object.assign(context, opening);
  }
  if (name === 'web_upload') {
    await require('./ipc-router')._callBackend('agent_internal_grants_check',
      { session_id: sessionId, path: String(params.path || '') });
  }
  if (name === 'mail_draft' || name === 'mail_send') return Object.assign(await CLOUD[name].context(name, params), context);
  if (CLOUD[name]) return Object.assign(context, await CLOUD[name].context(name, params));
  if (CUA.has(name)) {
    if (selected.gated) context.computer = require('./agent-cua').approvalContext(name, params, sessionId);
    return context;
  }
  if (selected.module === 'espacios') {
    Object.assign(context, await require('./agent-renderer-tools').runRendererTool('espacios_context'));
    return context;
  }
  if (selected.module !== 'autoimg' || !selected.gated) return context;
  const auth = require('./google-session');
  const scope = require('./autoimg-user-scope');
  const store = require('./autoimg-user-store');
  const session = auth.captureAuthSession();
  context.account = scope.getActiveEmail() || 'Sin cuenta conectada';
  context.account_id = session.userKey;
  if (name === 'autoimg_cancel_operation') return context;
  const tokens = await auth.getValidTokens(session);
  auth.assertAuthSessionCurrent(session);
  if (!tokens || !session.userKey) throw new Error('Conecta tu cuenta de Google antes de pedir esta acción');
  const scopes = [...new Set(String(tokens.scope || '').split(/\s+/).filter(Boolean))].sort();
  const prefix = 'https://www.googleapis.com/auth/';
  if (!scopes.includes(`${prefix}spreadsheets`)) {
    throw new Error('No hay permiso verificado para modificar la hoja; vuelve a conectar Google en AutoIMG');
  }
  if (['autoimg_scan_all', 'autoimg_scan_and_sync', 'autoimg_rename_export'].includes(name)
    && !scopes.includes(`${prefix}drive`)) {
    throw new Error('No hay permiso verificado para esta operación de Drive; vuelve a conectar Google en AutoIMG');
  }
  const sheets = require('./google-sheets-service');
  context.sheet_id = sheets.getSheetId() || store.loadSheetConfig().sheet_id;
  context.scopes = scopes;
  context.auth_identity = hash({ refresh: tokens.refresh_token, client: auth.getOAuthConfig().clientId });
  return context;
}

function draftsDir(sessionId) {
  const safe = String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  if (!safe) throw new Error('Los borradores requieren una conversación');
  const { antaresUserData } = require('./canvas-assets');
  return antaresUserData('ai-agent', 'drafts', safe);
}

function draftName(value) {
  const name = String(value || '').trim();
  if (!name || name !== path.basename(name) || /[<>:"/\\|?*\x00]/.test(name) || name === '.' || name === '..') {
    throw new Error(`Nombre de archivo no válido: ${value}`);
  }
  return name.toLowerCase().endsWith('.pdf') ? name : `${name}.pdf`;
}

async function exportReportPdf(def, params, sessionId) {
  const { _callBackend } = require('./ipc-router');
  const ids = Array.isArray(params.ids) ? params.ids.map(String) : [];
  const rendered = params.id
    ? await _callBackend(def.single, { id: String(params.id) })
    : await _callBackend(def.consolidated, ids.length ? { [def.idsKey]: ids } : {});
  const { BrowserWindow, session } = require('electron');
  const { renderHtmlToPdf } = require('./pdf-render');
  const filename = draftName(params.filename);
  const out = await renderHtmlToPdf({ html: rendered.html, filename }, { BrowserWindow, session }, null);
  const dir = draftsDir(sessionId);
  await fs.promises.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${require('node:crypto').randomUUID().slice(0, 8)}-${filename}`);
  await fs.promises.copyFile(out.saved_path, target, fs.constants.COPYFILE_EXCL);
  await fs.promises.rm(out.saved_path, { force: true });
  return { saved_path: target, filename, artifact_metadata: { family: 'html', template_id: def.single,
    template_revision: require('node:crypto').createHash('sha256').update(rendered.html).digest('hex'),
    module: def.module, sources: [{ kind: 'records', ids: params.id ? [String(params.id)] : ids }],
  }, ...(rendered.count !== undefined ? { count: rendered.count } : {}) };
}

async function saveNativePdf(params, sessionId, data) {
  const filename = draftName(params.filename);
  const dir = draftsDir(sessionId);
  await fs.promises.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${require('node:crypto').randomUUID().slice(0, 8)}-${filename}`);
  await fs.promises.writeFile(target, Buffer.from(data.pdf_base64, 'base64'), { flag: 'wx' });
  return { saved_path: target, filename, count: data.count, artifact_metadata: { family: 'html',
    template_id: params.format || params.layout || 'default', module: data.module,
    sources: [{ kind: 'rows', count: params.rows.length }], template_revision: data.template_revision } };
}

async function generateDocument(params, sessionId) {
  const { _callBackend } = require('./ipc-router');
  const plan = await _callBackend('agent_internal_document_plan', { session_id: sessionId, params });
  if (plan.complete) return plan.result;
  const { runRendererTool } = require('./agent-renderer-tools');
  const { BrowserWindow, session } = require('electron');
  const saved = [];
  for (const item of plan.items) {
    const { html } = await runRendererTool('document_render', item);
    const out = await require('./pdf-render').renderHtmlToPdf({ html, filename: item.filename }, { BrowserWindow, session }, null);
    const dir = draftsDir(sessionId);
    await fs.promises.mkdir(dir, { recursive: true });
    const target = path.join(dir, `${require('node:crypto').randomUUID().slice(0, 8)}-${draftName(item.filename)}`);
    await fs.promises.copyFile(out.saved_path, target, fs.constants.COPYFILE_EXCL);
    await fs.promises.rm(out.saved_path, { force: true });
    saved.push(target);
  }
  return { generated: true, saved_paths: saved, artifact_metadata: plan.metadata };
}

const designTool = (name, params, { sessionId }) =>
  require('./agent-design-tools').run(name, params, { sessionId, dir: `${draftsDir(sessionId)}.screens` });
const LOCAL_TOOLS = {
  ...Object.fromEntries(Object.keys(DESIGN).map((name) => [name, designTool])),
  profile_onboarding_save: (_name, params, { sessionId }) => require('./agent-profiles').saveSessionOnboarding(sessionId, params),
  lease_issue: leaseHttp.runTool,
  http_request: leaseHttp.runTool,
};

async function runNativeTool(name, params, { sessionId, approvedContext, profileId, browserMode, browserLabel, signal, leaseRun } = {}) {
  if (!SPECS.some((s) => s.name === name)) throw new Error(`Herramienta nativa no disponible: ${name}`);
  if (name === SCRIPT_TOOL) throw new Error('script_run se ejecuta en el motor del agente, no en el backend');
  if (REPORT_EXPORTS[name]) return exportReportPdf(REPORT_EXPORTS[name], params || {}, sessionId);
  if (SPECS.find((s) => s.name === name).gated) {
    const current = await nativeToolContext(name, sessionId, params || {}, profileId);
    if (!approvedContext || JSON.stringify(current) !== JSON.stringify(approvedContext)) {
      if (name === 'web_download') throw new Error('El destino de la descarga cambió; solicita una nueva aprobación');
      if (WEB[name]) throw new Error('La página cambió después de aprobar; vuelve a leerla con web_read y solicita una nueva aprobación');
      if (CUA.has(name)) throw new Error('La ventana o el elemento cambiaron después de aprobar; vuelve a leerla y solicita una nueva aprobación');
      throw new Error('La cuenta, los permisos o la hoja cambiaron después de aprobar; solicita una nueva aprobación');
    }
  }
  if (Object.hasOwn(LOCAL_TOOLS, name)) return LOCAL_TOOLS[name](name, params || {}, { sessionId, ...leaseRun, signal });
  if (CLOUD[name]) return CLOUD[name].run(name, params || {}, { dir: draftsDir(sessionId), approvedContext });
  if (CUA.has(name)) return require('./agent-cua').run(name, params || {}, { sessionId, dir: `${draftsDir(sessionId)}.screens` });
  if (WEB[name]) {
    return require('./agent-browser').run(name, params || {},
      { dir: `${draftsDir(sessionId)}.screens`, drafts: draftsDir(sessionId), approvedContext, sessionId, profileId, browserMode, browserLabel, signal,
        resolvePath: sessionId
          ? (target) => require('./ipc-router')._callBackend('agent_internal_path_status', { session_id: sessionId, path: target })
          : null });
  }
  if (name === 'document_generate') return generateDocument(params, sessionId);
  if ((name === 'canvas_fill_fields' || name === 'canvas_apply_layers')
    && !require('./agent-renderer-tools').isRendererAvailable()) {
    return require('./ipc-router')._callBackend(name === 'canvas_apply_layers' ? 'agent_canvas_apply_layers' : 'agent_canvas_fill', params || {});
  }
  if (RENDERER_TOOLS[name]) {
    const result = await require('./agent-renderer-tools').runRendererTool(name,
      { ...params, ...(approvedContext?.account_id ? { _expected_account_id: approvedContext.account_id } : {}) },
      { gated: !!RENDERER_TOOLS[name][3] });
    return name === 'padron_export_pdf' || name === 'volantes_export_pdf' ? saveNativePdf(params, sessionId, result) : result;
  }
  if (require('../shared/ipc-method-catalog').nativeDispatchFor(name) !== 'autoimg') {
    throw new Error(`Herramienta nativa no disponible: ${name}`);
  }
  const result = await require('./autoimg-handlers').handleAutoimgCall(name, params || {});
  require('./autoimg-security').assertNoSecretInObject(result);
  return result;
}

module.exports = { nativeToolSpecs, nativeToolContext, runNativeTool, draftName, draftsDir };
