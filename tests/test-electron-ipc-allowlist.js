
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { assertNativeInput } = require('../electron/ipc-native-input');

const ROOT = path.resolve(__dirname, '..');
const API_PATH = path.join(ROOT, 'frontend', 'src', 'api.ts');
const API_DIR = path.join(ROOT, 'frontend', 'src', 'api');
const PRELOAD_PATH = path.join(ROOT, 'electron', 'preload.js');
const CATALOG_PATH = path.join(ROOT, 'shared', 'ipc-method-catalog.js');
const memoryShare = require('../shared/ipc-method-catalog.json').methods;
for (const method of ['informes_ot_review', 'informes_ot_preview', 'informes_ot_start']) {
  assert.deepEqual(memoryShare[method].fileTokens, [['template'], ['cuadro'], ['files', '*']]);
  assert.ok(!memoryShare[method].orchestratable);
}
assert.deepEqual(memoryShare.informes_ot_start.writePathKeys, ['output_folder']);
const profileSave = memoryShare.agent_profile_save;
if (profileSave.handler !== 'native:agent' || profileSave.internal || profileSave.orchestratable
  || profileSave.inputSchema.required.includes('proposal_id') || profileSave.inputSchema.properties.proposal_id.type !== 'string') {
  throw new Error('La propuesta solo puede guardarse desde el método público de perfiles');
}
const houseRules = profileSave.inputSchema.properties.house_rules;
if (profileSave.inputSchema.required.includes('house_rules') || houseRules?.type !== 'string' || houseRules.maxLength !== 2000) {
  throw new Error('Las reglas de la casa son un campo opcional y acotado del perfil');
}
const { agent_settings_get: readSettings, agent_settings_set: writeSettings } = memoryShare;
if (readSettings.handler !== 'native:agent' || !readSettings.idempotent || writeSettings.handler !== 'native:agent'
  || writeSettings.idempotent || !writeSettings.validateNativeInput
  || [readSettings, writeSettings].some((spec) => spec.internal || spec.orchestratable)) {
  throw new Error('El ajuste de suspensión solo debe estar disponible desde el renderer validado');
}
const { agent_tasks_run: runTask, agent_tasks_cancel: cancelTask } = memoryShare;
if (!profileSave.inputSchema.properties.proactive || profileSave.inputSchema.required.includes('proactive') ||
  !writeSettings.inputSchema.properties.proactive_daily_turns ||
  ![runTask, cancelTask].every(({ inputSchema, handler, internal, orchestratable }) =>
    handler === 'native:agent' && !internal && !orchestratable &&
    inputSchema.properties.idea.type === 'boolean' && !inputSchema.required.includes('idea'))) {
  throw new Error('La configuración y las acciones proactivas amplían los métodos públicos con campos opcionales');
}
assert.doesNotThrow(() => assertNativeInput(writeSettings.inputSchema, { keep_awake: false }));
assert.doesNotThrow(() => assertNativeInput(writeSettings.inputSchema, { proactive_daily_turns: 4 }));
assert.throws(() => assertNativeInput(writeSettings.inputSchema, {}), /no cumplen el esquema/);
assert.throws(() => assertNativeInput(writeSettings.inputSchema, { proactive_daily_turns: 31 }), /no cumplen el esquema/);
if (memoryShare.agent_memory_share.handler !== 'native:agent' || memoryShare.agent_internal_memory_share.internal !== true) {
  throw new Error('Compartir memoria valida los perfiles en Electron y reserva la escritura para el backend interno');
}
const memoryUpdate = memoryShare.agent_memory_update.inputSchema;
if (!['workstream_status', 'next_step', 'entity_type', 'aliases'].every((key) => key in memoryUpdate.properties && !memoryUpdate.required.includes(key))) {
  throw new Error('Los campos de memoria tipada son opcionales en agent_memory_update');
}

const VALID_HANDLERS = /^(backend:[a-z0-9_]+|native:(dialog|autoimg|ubicaciones|spotify|connections|agent|session|supabase_admin))$/;
const VALID_TIMEOUTS = new Set(['normal', 'long', 'heavy']);
const VALID_LANES = new Set(['sync', 'light', 'heavy']);

const taskSave = memoryShare.agent_tasks_save;
for (const [method, payload] of [
  ['agent_tasks_pause', { id: 'task', paused: true }],
  ['agent_tasks_stop', { id: 'task', run_id: 'run' }],
]) {
  const entry = memoryShare[method];
  assert.equal(entry.handler, 'native:agent');
  assert.ok(entry.validateNativeInput && !entry.internal && !entry.orchestratable);
  assert.doesNotThrow(() => assertNativeInput(entry.inputSchema, payload));
  assert.throws(() => assertNativeInput(entry.inputSchema, { id: 'task' }), /no cumplen el esquema/);
}
const trigger = taskSave.inputSchema.properties.trigger;
if (taskSave.handler !== 'native:agent' || taskSave.inputSchema.required.includes('trigger') ||
  trigger.additionalProperties !== false || trigger.properties.token ||
  !['email_received', 'drive_file_added', 'webhook'].every((type) => trigger.properties.type.enum.includes(type))) {
  throw new Error('Los disparadores externos amplían agent_tasks_save sin exponer la credencial local');
}
const taskVerify = memoryShare.agent_tasks_verify.inputSchema;
if (!['task_completed', 'task_result_new', 'task_result_verified'].every((type) => trigger.properties.type.enum.includes(type))
  || !taskVerify.properties.run_id || taskVerify.required.includes('run_id')) {
  throw new Error('El encadenamiento agrega condiciones y admite verificar una corrida por ID opcional');
}
if (!taskSave.inputSchema.properties.field_report_trial
  || !memoryShare.agent_internal_field_report.internal
  || memoryShare.agent_internal_field_report.lane !== 'heavy') {
  throw new Error('La revisión de PDF se ejecuta por el backend interno con el ensayo existente');
}
if (!['artifact', 'task', 'decision'].every(
  (kind) => memoryShare.agent_message_origin.inputSchema.properties.kind.enum.includes(kind),
)) throw new Error('El origen de decisiones amplía los destinos de historial publicados');

const browserTab = new RegExp(memoryShare.agent_browser.inputSchema.properties.tab.pattern);
if (!['agent', 'user', 'tab-1', 'tab-27'].every((id) => browserTab.test(id))
  || ['', 'tab-0', 'tab-other', 'tab-1\n'].some((id) => browserTab.test(id))) {
  throw new Error('El catálogo del navegador debe admitir las pestañas que crea Electron');
}

const messageSend = memoryShare.agent_message_send;
if (messageSend.handler !== 'native:agent' || messageSend.internal || messageSend.idempotent ||
  messageSend.inputSchema.required?.includes('delivery') ||
  JSON.stringify(messageSend.inputSchema.properties.delivery.enum) !== '["steer"]') {
  throw new Error('La entrega durante un encargo debe ser opcional y conservar la ruta pública de escritura');
}
const transcript = require('../shared/ipc-method-catalog.json').methods.agent_messages_list;
const sessionList = memoryShare.agent_sessions_list;
if (sessionList.handler !== 'native:agent' || !sessionList.idempotent
  || sessionList.inputSchema.required?.includes('include_profile_activity')
  || sessionList.inputSchema.properties.include_profile_activity.type !== 'boolean') {
  throw new Error('La actividad de perfiles debe ser opcional en el listado de sesiones de solo lectura');
}
if (transcript.handler !== 'native:agent' || !transcript.idempotent
  || transcript.outputSchema.properties.messages.items.properties.attachments.items.required.join(',') !== 'path,folder') {
  throw new Error('El historial debe conservar adjuntos por mensaje sin ampliar permisos ni cambiar su ruta IPC');
}
for (const method of ['agent_messages_page', 'agent_messages_search', 'agent_message_origin']) {
  const spec = require('../shared/ipc-method-catalog.json').methods[method];
  if (spec.handler !== 'native:agent' || !spec.idempotent || !spec.inputSchema.required.includes('session_id')) {
    throw new Error(`${method} debe ser una lectura del historial limitada a una conversación`);
  }
}

const pageAction = require('../shared/ipc-method-catalog.json').methods.agent_artifact_action;
if (pageAction.handler !== 'native:agent' || !pageAction.inputSchema.properties.action.enum.includes('open')) {
  throw new Error('Las páginas deben abrirse mediante agent_artifact_action en el proceso principal');
}
if (JSON.stringify(pageAction.inputSchema.properties.color_scheme.enum) !== '["light","dark"]') {
  throw new Error('La apariencia de las páginas debe limitarse a claro u oscuro');
}
if (!pageAction.inputSchema.properties.action.enum.includes('open_in_browser')) {
  throw new Error('Los informes PDF deben abrirse mediante agent_artifact_action');
}

function extractApiMethods(source, calleePattern = /_invoke(?:Invalidating)?\b/g) {
  const methods = new Set();
  let at;
  while ((at = calleePattern.exec(source)) !== null) {
    let i = at.index + at[0].length;
    while (i < source.length && /\s/.test(source[i])) i++;

    if (source[i] === '<') {
      let depth = 0;
      for (; i < source.length; i++) {
        const ch = source[i];
        if (ch === '<') depth++;
        else if (ch === '>') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
      while (i < source.length && /\s/.test(source[i])) i++;
    }

    if (source[i] !== '(') continue;
    i++;
    while (i < source.length && /\s/.test(source[i])) i++;

    const quote = source[i];
    if (quote !== "'" && quote !== '"') continue;
    i++;
    let name = '';
    while (i < source.length && source[i] !== quote) {
      name += source[i];
      i++;
    }
    if (/^[a-zA-Z0-9_]+$/.test(name)) {
      methods.add(name);
    }
  }
  return methods;
}

function extractPreloadMethods(source) {
  const methods = new Set();
  const re = /ipcRenderer\.invoke\(\s*['"]ipc-call['"]\s*,\s*['"]([^'"]+)['"]/g;
  let match;
  while ((match = re.exec(source)) !== null) {
    methods.add(match[1]);
  }
  return methods;
}

function main() {
  const apiSource = fs.readFileSync(API_PATH, 'utf8');
  const preloadSource = fs.readFileSync(PRELOAD_PATH, 'utf8');
  const catalog = require(CATALOG_PATH);

  const apiMethods = extractApiMethods(apiSource);
  for (const file of fs.readdirSync(API_DIR).filter((f) => f.endsWith('.ts'))) {
    const moduleSource = fs.readFileSync(path.join(API_DIR, file), 'utf8');
    for (const m of extractApiMethods(moduleSource)) apiMethods.add(m);
    for (const m of extractApiMethods(moduleSource, /\binvoke\b/g)) apiMethods.add(m);
  }
  const preloadMethods = extractPreloadMethods(preloadSource);
  const knownUsedMethods = new Set([...apiMethods, ...preloadMethods]);
  const allowed = catalog.METHOD_NAMES;
  if (!apiMethods.has('agent_credentials') || !catalog.PUBLIC_METHOD_NAMES.has('agent_credentials') ||
      catalog.METHODS.agent_credentials.handler !== 'native:agent') {
    throw new Error('La tarjeta de secretos solo usa el método público validado por Electron');
  }
  const credentialSchema = catalog.METHODS.agent_credentials.inputSchema;
  const { assertNativeInput } = require('../electron/ipc-native-input');
  const { throws } = require('node:assert/strict');
  const save = { action: 'save', session_id: 's1', secret_name: 'api', hosts: ['api.ejemplo.com'] };
  assertNativeInput(credentialSchema, save);
  assertNativeInput(credentialSchema, { action: 'revoke', session_id: 's1', id: '0'.repeat(32) });
  for (const invalid of [{ ...save, value: 'synthetic' }, { action: 'revoke', session_id: 's1' }]) {
    throws(() => assertNativeInput(credentialSchema, invalid));
  }
  for (const method of ['agent_internal_credential_save', 'agent_internal_lease']) {
    if (!catalog.INTERNAL_METHODS.has(method) || catalog.PUBLIC_METHOD_NAMES.has(method) || knownUsedMethods.has(method)) {
      throw new Error('El renderer no debe acceder al vault ni redimir pases');
    }
  }
  const usageRead = 'agent_usage_list';
  const usageWrite = 'agent_internal_profile_usage_record';
  if (!apiMethods.has(usageRead) || !catalog.PUBLIC_METHOD_NAMES.has(usageRead) || !catalog.IDEMPOTENT_METHODS.has(usageRead)
    || !catalog.INTERNAL_METHODS.has(usageWrite) || catalog.PUBLIC_METHOD_NAMES.has(usageWrite)
    || catalog.IDEMPOTENT_METHODS.has(usageWrite) || knownUsedMethods.has(usageWrite)) {
    throw new Error('El renderer solo puede leer el uso diario; cada escritura privada se aplica una vez.');
  }
  const mcpPrepare = 'mcp_server_stdio_prepare';
  if (!catalog.INTERNAL_METHODS.has(mcpPrepare) || catalog.PUBLIC_METHOD_NAMES.has(mcpPrepare)
    || knownUsedMethods.has(mcpPrepare)) {
    throw new Error('La preparación del comando MCP solo está disponible para el proceso principal.');
  }
  const memoryRevision = 'agent_internal_memory_revision';
  if (!allowed.has(memoryRevision) || knownUsedMethods.has(memoryRevision)
    || !catalog.INTERNAL_METHODS.has(memoryRevision) || !catalog.IDEMPOTENT_METHODS.has(memoryRevision)) {
    throw new Error('La revisión de memoria es una lectura privada del agente.');
  }
  for (const m of ['agent_internal_memory_promote', 'agent_internal_memory_dream_input', 'agent_internal_memory_consolidate']) {
    if (!allowed.has(m) || knownUsedMethods.has(m) || !catalog.INTERNAL_METHODS.has(m)) {
      throw new Error('La promoción y la consolidación de memoria son llamadas privadas del agente.');
    }
  }
  const imagePreview = catalog.METHODS.agent_artifact_action;
  const internalImagePreview = catalog.METHODS.agent_internal_artifact_action;
  if (!imagePreview.inputSchema.properties.action.enum.includes('save_living_ui')
    || ['panel_id', 'state_json'].some(key => !imagePreview.inputSchema.properties[key]
      || JSON.stringify(imagePreview.inputSchema.properties[key]) !== JSON.stringify(internalImagePreview.inputSchema.properties[key]))) {
    throw new Error('La copia de una tarjeta debe conservar el panel y el estado hasta el backend');
  }
  if (!imagePreview.inputSchema.properties.action.enum.includes('save_design_adjustments')
    || JSON.stringify(imagePreview.inputSchema.properties.adjustments) !== JSON.stringify(internalImagePreview.inputSchema.properties.adjustments)) {
    throw new Error('El guardado de ajustes de Design debe conservar el mismo contrato hasta el backend privado');
  }
  if (!apiMethods.has('agent_artifact_action') || imagePreview.handler !== 'native:agent'
    || internalImagePreview.internal !== true
    || JSON.stringify(imagePreview.inputSchema.properties.full_size) !== JSON.stringify(internalImagePreview.inputSchema.properties.full_size)
    || imagePreview.inputSchema.properties.full_size.type !== 'boolean'
    || catalog.IDEMPOTENT_METHODS.has('agent_artifact_action')) {
    throw new Error('El preview de imágenes debe conservar el contrato privado de artefactos y la allowlist');
  }
  if (!apiMethods.has('agent_file_preview') || !allowed.has('agent_file_preview')
    || catalog.METHODS.agent_file_preview.handler !== 'native:agent'
    || !catalog.IDEMPOTENT_METHODS.has('agent_file_preview')
    || !catalog.INTERNAL_METHODS.has('agent_internal_file_preview')) {
    throw new Error('La vista de archivos debe pasar por el agente y mantener privadas las rutas seleccionadas.');
  }
  if (!apiMethods.has('agent_workspace_set') || !allowed.has('agent_workspace_set')
    || catalog.METHODS.agent_workspace_set.handler !== 'native:agent'
    || catalog.METHODS.agent_workspace_set.timeout !== 'long'
    || catalog.METHODS.agent_workspace_set.inputSchema.properties.select.type !== 'boolean'
    || catalog.IDEMPOTENT_METHODS.has('agent_workspace_set')) {
    throw new Error('La carpeta de trabajo debe seleccionarse por el puente nativo sin reintentos de escritura.');
  }
  if (!apiMethods.has('agent_canvas_apply_layers') || !allowed.has('agent_canvas_apply_layers')
    || catalog.METHODS.agent_canvas_apply_layers.handler !== 'backend:agent_internal'
    || catalog.IDEMPOTENT_METHODS.has('agent_canvas_apply_layers')) {
    throw new Error('La edición de capas Canvas debe usar el puente permitido sin reintentos de escritura.');
  }
  if (!apiMethods.has('agent_session_model_set') || !allowed.has('agent_session_model_set')
    || catalog.METHODS.agent_session_model_set.handler !== 'native:agent') {
    throw new Error('El selector de modelos debe usar el método nativo permitido del agente.');
  }
  if (!apiMethods.has('agent_summary_resume') || !allowed.has('agent_summary_resume')
    || catalog.METHODS.agent_summary_resume.handler !== 'native:agent'
    || catalog.IDEMPOTENT_METHODS.has('agent_summary_resume')) {
    throw new Error('Reanudar la compactación usa el puente nativo sin reintentos de escritura.');
  }
  if (!apiMethods.has('agent_session_permissions_set') || !allowed.has('agent_session_permissions_set')
    || catalog.METHODS.agent_session_permissions_set.handler !== 'native:agent') {
    throw new Error('El selector de permisos debe usar el método nativo permitido del agente.');
  }
  const policyPreview = catalog.METHODS.agent_policy_preview;
  if (!apiMethods.has('agent_policy_preview') || !catalog.PUBLIC_METHOD_NAMES.has('agent_policy_preview')
    || policyPreview.handler !== 'native:agent' || !policyPreview.idempotent || !policyPreview.validateNativeInput
    || policyPreview.orchestratable) {
    throw new Error('La vista previa de permisos es una lectura validada disponible desde el renderer');
  }
  if (!apiMethods.has('history_save_status') || !allowed.has('history_save_status')
    || !catalog.IDEMPOTENT_METHODS.has('history_save_status') || catalog.IDEMPOTENT_METHODS.has('history_save')) {
    throw new Error('Solo la consulta del recibo usa los reintentos generales del puente de historial.');
  }
  if (!apiMethods.has('agent_session_reasoning_set') || !allowed.has('agent_session_reasoning_set')
    || catalog.METHODS.agent_session_reasoning_set.handler !== 'native:agent') {
    throw new Error('El selector de razonamiento debe usar el método nativo permitido del agente.');
  }
  for (const method of ['agent_inbox_list', 'agent_suggestion_dismiss']) {
    if (!apiMethods.has(method) || !allowed.has(method) || catalog.METHODS[method].handler !== 'native:agent'
      || catalog.IDEMPOTENT_METHODS.has(method) !== (method === 'agent_inbox_list')) {
      throw new Error('La bandeja usa el puente nativo y reintenta solo la lectura.');
    }
  }
  const refreshMethod = 'connections_token_refresh';
  if (!catalog.INTERNAL_METHODS.has(refreshMethod) || knownUsedMethods.has(refreshMethod)) {
    throw new Error('El refresco de conexiones debe ser interno, sin acceso del renderer.');
  }
  for (const method of ['agent_internal_approval_ensure', 'agent_internal_dispatch']) {
    if (!catalog.INTERNAL_METHODS.has(method) || knownUsedMethods.has(method)
      || catalog.METHODS[method].inputSchema.properties.context.type !== 'object') {
      throw new Error('El contexto de aprobación debe viajar únicamente por el puente privado del agente.');
    }
  }

  const windowManagerSource = fs.readFileSync(path.join(ROOT, 'electron', 'window-manager.js'), 'utf8');
  if (!windowManagerSource.includes('PUBLIC_METHOD_NAMES')) {
    throw new Error('window-manager debe pasar PUBLIC_METHOD_NAMES al preload, sin métodos internos.');
  }
  const internalInPublic = [...catalog.INTERNAL_METHODS].filter((m) => catalog.PUBLIC_METHOD_NAMES.has(m));
  const missingFromPublic = [...knownUsedMethods].filter((m) => allowed.has(m) && !catalog.PUBLIC_METHOD_NAMES.has(m));

  const missingFromAllowlist = [...apiMethods].filter((m) => !allowed.has(m));
  const unexpectedInAllowlist = [...allowed].filter((m) => !knownUsedMethods.has(m));

  const invalidEntries = [];
  for (const [name, entry] of Object.entries(catalog.METHODS)) {
    if (!/^[a-z0-9_]+$/.test(name)) invalidEntries.push(`${name}: nombre inválido`);
    if (!entry || typeof entry !== 'object' || !VALID_HANDLERS.test(entry.handler)) {
      invalidEntries.push(`${name}: handler inválido (${JSON.stringify(entry && entry.handler)})`);
      continue;
    }
    if (entry.timeout !== undefined && !VALID_TIMEOUTS.has(entry.timeout)) {
      invalidEntries.push(`${name}: timeout inválido (${entry.timeout})`);
    }
    if (entry.lane !== undefined) {
      if (!entry.handler.startsWith('backend:')) {
        invalidEntries.push(`${name}: lane declarado en método nativo`);
      } else if (!VALID_LANES.has(entry.lane)) {
        invalidEntries.push(`${name}: lane inválido (${entry.lane})`);
      }
    }
    if (entry.fileTokens !== undefined && !(
      Array.isArray(entry.fileTokens)
      && entry.fileTokens.every((schema) => Array.isArray(schema) && schema.every((s) => typeof s === 'string'))
    )) {
      invalidEntries.push(`${name}: fileTokens debe ser una lista de rutas de segmentos`);
    }
    if (entry.validateNativeInput === true && (!entry.handler.startsWith('native:') || !entry.inputSchema)) {
      invalidEntries.push(`${name}: la validación nativa requiere un handler nativo con esquema`);
    }
    if (entry.pdfOutputPath && (!entry.handler.startsWith('backend:') || !entry.writePathKeys?.includes(entry.pdfOutputPath))) {
      invalidEntries.push(`${name}: la salida PDF debe declararse como campo de escritura Python`);
    }
  }

  const timeoutDrift = [
    ['version', 30_000],
    ['db_import', 300_000],
    ['process_start', 900_000],
    ['canvas_export_cmyk_pdf', 900_000],
    ['print_pdf', 900_000],
    ['html_to_pdf', 900_000],
  ].filter(([m, ms]) => catalog.timeoutMsFor(m) !== ms);

  let failed = false;

  if (invalidEntries.length > 0) {
    console.error(
      `[FAIL] Entradas inválidas en shared/ipc-method-catalog.json:\n  - ${invalidEntries.join('\n  - ')}`
    );
    failed = true;
  }

  if (missingFromAllowlist.length > 0) {
    console.error(
      `[FAIL] Métodos usados en api.ts/api/*.ts pero no en ALLOWED_RENDERER_METHODS:\n  - ${missingFromAllowlist.join('\n  - ')}`
    );
    failed = true;
  }

  if (internalInPublic.length > 0) {
    console.error(
      `[FAIL] Métodos internos expuestos en PUBLIC_METHOD_NAMES:\n  - ${internalInPublic.join('\n  - ')}`
    );
    failed = true;
  }

  if (missingFromPublic.length > 0) {
    console.error(
      `[FAIL] Métodos usados por el renderer ausentes de PUBLIC_METHOD_NAMES:\n  - ${missingFromPublic.join('\n  - ')}`
    );
    failed = true;
  }

  if (timeoutDrift.length > 0) {
    console.error(
      `[FAIL] Timeouts del catálogo divergen del contrato esperado:\n  - ${timeoutDrift.map(([m]) => m).join('\n  - ')}`
    );
    failed = true;
  }

  if (unexpectedInAllowlist.length > 0) {
    console.warn(
      `[WARN] Métodos en ALLOWED_RENDERER_METHODS no usados en api.ts/api/*.ts (pueden ser legacy):\n  - ${unexpectedInAllowlist.join('\n  - ')}`
    );
  }

  if (!failed) {
    console.log(
      `[PASS] Catálogo IPC sincronizado: ${apiMethods.size} métodos de api.ts/api/*.ts presentes; ` +
      `${catalog.METHOD_NAMES.size} métodos en catálogo (${catalog.BACKEND_METHODS.length} backend).`
    );
    process.exit(0);
  }

  process.exit(1);
}

main();
