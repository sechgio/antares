'use strict';

const { validateRoutineLimits } = require('./agent-profiles');
const workflow = require('./agent-workflow-template');

// Plantillas portables de agentes: exporta un perfil a un paquete JSON sin
// identidad local ni estado, y valida paquetes importados antes de crearlos.
// Las credenciales nunca viajan: el modelo referencia proveedor+nombre, no llaves.

const TEMPLATE_FORMAT = 'antares-agent-template/v1';
const ROUTINE_TEMPLATE_FORMAT = 'antares-agent-template/v2';
const fieldReport = require('../shared/agent-field-report.json');
const MAX_BUNDLE_CHARS = 64 * 1024;

const PROFILE_FIELDS = [
  'name',
  'color',
  'description',
  'role',
  'instructions',
  'soul',
  'identity',
  'user',
  'starter',
  'memory_scope',
  'daily_tokens',
  'max_routines',
  'routine_min_minutes',
];
const TEMPLATE_FIELDS = new Set(['format', 'tools', 'tools_deny', 'model', ...PROFILE_FIELDS]);

function templateMetadata(format, routine) {
  if (format === TEMPLATE_FORMAT) return {};
  if (format === ROUTINE_TEMPLATE_FORMAT && routine === fieldReport.id) return { routine_template: routine };
  throw new Error('Formato de plantilla no reconocido o rutina no disponible');
}

function exportMetadata(profile) {
  return profile.routine_template === fieldReport.id
    ? { format: ROUTINE_TEMPLATE_FORMAT, routine_template: fieldReport.id }
    : { format: TEMPLATE_FORMAT };
}

// includeUser=false omite USER.md (datos del usuario) al compartir la plantilla.
function exportTemplate(profile, options) {
  return profile?.workflow_template ? workflow.exportWorkflow(profile) : exportProfile(profile, options);
}

function exportProfile(profile, { includeUser = false } = {}) {
  if (!profile || typeof profile !== 'object') throw new Error('El perfil no existe');
  const bundle = { ...exportMetadata(profile), name: profile.name };
  for (const field of PROFILE_FIELDS.slice(1)) {
    if (field === 'user' && !includeUser) continue;
    if (profile[field] !== undefined) bundle[field] = profile[field];
  }
  if (Array.isArray(profile.tools)) bundle.tools = [...profile.tools];
  if (Array.isArray(profile.tools_deny) && profile.tools_deny.length) bundle.tools_deny = [...profile.tools_deny];
  if (profile.model) bundle.model = { provider: profile.model.provider, model: profile.model.model };
  return bundle;
}

function validStringList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function validateTemplate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('La plantilla debe ser un objeto JSON');
  }
  const serialized = JSON.stringify(raw);
  if (serialized.length > MAX_BUNDLE_CHARS) throw new Error('La plantilla excede el tamaño máximo');
  if (raw.format === workflow.FORMAT) return workflow.validateWorkflowBundle(raw);
  const params = templateMetadata(raw.format, raw.routine_template);
  const unknown = Object.keys(raw).filter((key) => !TEMPLATE_FIELDS.has(key) && !Object.hasOwn(params, key));
  if (unknown.length) throw new Error(`La plantilla tiene campos no reconocidos: ${unknown.join(', ')}`);
  if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error('La plantilla necesita un nombre');
  for (const field of ['color', 'description', 'role', 'instructions', 'soul', 'identity', 'user', 'starter', 'memory_scope']) {
    if (raw[field] !== undefined && typeof raw[field] !== 'string') throw new Error(`El campo ${field} debe ser texto`);
  }
  if (raw.daily_tokens !== undefined && raw.daily_tokens !== null && !Number.isInteger(raw.daily_tokens)) {
    throw new Error('El presupuesto diario debe ser un entero o vacío');
  }
  validateRoutineLimits(raw);
  if (raw.tools !== undefined && !validStringList(raw.tools))
    throw new Error('Las herramientas deben ser una lista de texto');
  if (raw.tools_deny !== undefined && !validStringList(raw.tools_deny))
    throw new Error('Las herramientas bloqueadas deben ser una lista de texto');
  if (raw.model !== undefined) {
    if (
      !raw.model ||
      typeof raw.model !== 'object' ||
      typeof raw.model.provider !== 'string' ||
      typeof raw.model.model !== 'string'
    ) {
      throw new Error('El modelo debe indicar proveedor y modelo');
    }
  }
  for (const field of PROFILE_FIELDS) {
    if (raw[field] !== undefined) params[field] = raw[field];
  }
  if (raw.tools !== undefined) params.tools = raw.tools;
  if (raw.tools_deny !== undefined) params.tools_deny = raw.tools_deny;
  if (raw.model !== undefined) params.model = { provider: raw.model.provider, model: raw.model.model };
  return params;
}

module.exports = { TEMPLATE_FORMAT, exportTemplate, validateTemplate };
