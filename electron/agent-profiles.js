'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const yaml = require('js-yaml');
const { credential } = require('../shared/agent-portable-text.json');

const MAX_FILE_BYTES = 64 * 1024;
const MAX_SKILLS = 256;
const MAX_HOOKS = 32;
const MAX_HOOK_CONTEXT = 2000;
const MAX_HOOK_TOTAL = 8000;
const MAX_IDENTITY_CHARS = 4000;
const MAX_USER_CHARS = 4000;
const MAX_HOUSE_RULES_CHARS = 2000;
const ONBOARDING_SECRET_RE = new RegExp(credential, 'i');
const HOOK_EVENTS = new Set(['subagentStart', 'subagentStop', 'preToolUse', 'postToolUse']);
const HOOK_TOOL_EVENTS = new Set(['preToolUse', 'postToolUse']);

const DEFAULT_MAX_ROUTINES = 3;
const DEFAULT_ROUTINE_MIN_MINUTES = 30;

const PROFILE_PROPOSAL_TOOL = {
  name: 'profile_propose',
  module: 'agent',
  kind: 'meta',
  gated: false,
  replay_safe: true,
  description: 'Propone un agente nuevo en el chat cuando el usuario pide crearlo. Aclara su propósito si falta. Redacta instrucciones permanentes concretas, sin secretos. Solo el usuario puede revisar y guardar la propuesta.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 60 },
      description: { type: 'string', minLength: 1, maxLength: 200 },
      instructions: { type: 'string', minLength: 1, maxLength: 16_000 },
      skill_ids: { type: 'array', maxItems: 32, items: { type: 'string', pattern: '^[a-f0-9]{24}$' } },
      tools: { type: 'array', maxItems: 32, items: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,79}$' } },
    },
    required: ['name', 'description', 'instructions'],
  },
};

function suggestions(values, schema) {
  const pattern = new RegExp(schema.items.pattern);
  if (!Array.isArray(values) || values.length > schema.maxItems ||
      values.some(value => typeof value !== 'string' || !pattern.test(value) || ONBOARDING_SECRET_RE.test(value))) {
    throw new Error('Revisa las skills y herramientas sugeridas.');
  }
  return [...new Set(values)];
}

async function profileProposal(args, sessionId, { taskId, callId }) {
  const { requireSession, validation } = require('./agent-shared');
  if ((await requireSession(sessionId)).delegation) {
    throw validation('Propón un agente desde una conversación directa con el usuario');
  }
  const { createHash } = require('node:crypto');
  const id = createHash('sha256').update(JSON.stringify([sessionId, taskId, callId])).digest('hex');
  const proposal = { id };
  for (const [field, schema] of Object.entries(PROFILE_PROPOSAL_TOOL.inputSchema.properties)) {
    if (schema.type === 'array') {
      if (args?.[field] !== undefined) proposal[field] = suggestions(args[field], schema);
      continue;
    }
    const { maxLength } = schema;
    const value = typeof args?.[field] === 'string' ? args[field].trim() : '';
    if (!value || value.length > maxLength || ONBOARDING_SECRET_RE.test(value)) {
      throw new Error(`Usa texto sin secretos de 1 a ${maxLength} caracteres en ${field}. Ejemplo: {"name":"Revisor","description":"Revisa informes","instructions":"Señala datos faltantes y explica cómo verificarlos."}`);
    }
    proposal[field] = value;
  }
  return { text: JSON.stringify({ profile_proposal: proposal, message: 'Propuesta lista para revisar. El agente aún no se ha creado.' }) };
}

function validateRoutineLimits({ max_routines, routine_min_minutes }) {
  const { validation } = require('./agent-shared');
  if (max_routines != null && (!Number.isInteger(max_routines) || max_routines < 1 || max_routines > 10)) {
    throw validation('El máximo de rutinas debe ser un entero entre 1 y 10');
  }
  if (routine_min_minutes != null && (!Number.isInteger(routine_min_minutes) || routine_min_minutes < 5 || routine_min_minutes > 1440)) {
    throw validation('El intervalo mínimo de las rutinas debe ser un entero entre 5 y 1440 minutos');
  }
}

function readText(file, root) {
  try {
    const relative = path.relative(fs.realpathSync(root), fs.realpathSync(file));
    if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
      throw new Error('La ruta sale de la carpeta del perfil');
    }
    const handle = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const read = fs.readSync(handle, buffer, size, buffer.length - size, null);
        if (!read) break;
        size += read;
      }
      if (size > MAX_FILE_BYTES) throw new Error('El archivo excede 64 KiB');
      const content = buffer.subarray(0, size);
      if (!isUtf8(content)) throw new Error('El archivo debe ser texto UTF-8');
      return content.toString('utf8').replace(/^\uFEFF/, '');
    } finally {
      fs.closeSync(handle);
    }
  } catch (error) {
    throw new Error(`No se puede leer ${file}: ${error.message}`);
  }
}

function optionalText(file, root) {
  if (!fs.existsSync(file)) return '';
  const text = readText(file, root).trim();
  if (text.length > MAX_IDENTITY_CHARS) throw new Error(`${file}: excede ${MAX_IDENTITY_CHARS} caracteres`);
  return text;
}

function requiredText(value, field, file) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${file}: falta un ${field} de texto no vacío`);
  }
  return value;
}

function loadSkills(directory, root) {
  let handle;
  try {
    handle = fs.opendirSync(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw new Error(`No se puede leer ${directory}: ${error.message}`);
  }
  const entries = [];
  try {
    let entry;
    while ((entry = handle.readSync())) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      entries.push(entry);
      if (entries.length > MAX_SKILLS) throw new Error(`${directory}: supera el máximo de 256 skills`);
    }
  } finally {
    handle.closeSync();
  }
  const skills = new Map();
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(directory, entry.name, 'SKILL.md');
    const content = readText(file, root);
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
    if (!match) throw new Error(`${file}: falta frontmatter YAML con name y description`);
    if (match[1].length > 8192) throw new Error(`${file}: el frontmatter excede 8192 caracteres`);
    let metadata;
    try {
      metadata = yaml.load(match[1], { schema: yaml.JSON_SCHEMA });
    } catch (error) {
      throw new Error(`${file}: frontmatter YAML inválido: ${error.message}`);
    }
    const name = requiredText(metadata?.name, 'name', file);
    const description = requiredText(metadata?.description, 'description', file);
    if (name.length > 64) throw new Error(`${file}: name excede 64 caracteres`);
    if (description.length > 1024) throw new Error(`${file}: description excede 1024 caracteres`);
    if (skills.has(name)) throw new Error(`${file}: name de skill duplicado: ${name}`);
    skills.set(name, { id: `profile:${name}`, name, description, location: file, content });
  }
  return skills;
}

function loadHooks(directory, root) {
  const file = path.join(directory, 'hooks.json');
  if (!fs.existsSync(file)) return [];
  let document;
  try {
    document = JSON.parse(readText(file, root));
  } catch (error) {
    throw new Error(`${file}: JSON inválido: ${error.message}`);
  }
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error(`${file}: se espera un objeto con «hooks»`);
  }
  const extra = Object.keys(document).find((key) => key !== 'hooks');
  if (extra) throw new Error(`${file}: campo no admitido: ${extra}`);
  if (!Array.isArray(document.hooks)) throw new Error(`${file}: falta una lista «hooks»`);
  if (document.hooks.length > MAX_HOOKS) throw new Error(`${file}: supera el máximo de ${MAX_HOOKS} hooks`);
  let total = 0;
  return document.hooks.map((raw, index) => {
    const label = `${file}: hook ${index + 1}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label}: se espera un objeto`);
    const unknown = Object.keys(raw).find((key) => !['event', 'context', 'tools'].includes(key));
    if (unknown) throw new Error(`${label}: campo no admitido: ${unknown}`);
    if (!HOOK_EVENTS.has(raw.event)) {
      throw new Error(`${label}: event debe ser subagentStart, subagentStop, preToolUse o postToolUse`);
    }
    if (typeof raw.context !== 'string' || !raw.context.trim()) {
      throw new Error(`${label}: falta un context de texto no vacío`);
    }
    const context = raw.context.trim();
    if (context.length > MAX_HOOK_CONTEXT) throw new Error(`${label}: context excede ${MAX_HOOK_CONTEXT} caracteres`);
    total += context.length;
    if (total > MAX_HOOK_TOTAL) throw new Error(`${file}: el texto de los hooks excede ${MAX_HOOK_TOTAL} caracteres`);
    if (raw.tools === undefined) return { event: raw.event, context };
    if (!HOOK_TOOL_EVENTS.has(raw.event)) throw new Error(`${label}: tools solo se admite en preToolUse y postToolUse`);
    if (
      !Array.isArray(raw.tools) ||
      raw.tools.length === 0 ||
      raw.tools.length > 32 ||
      raw.tools.some((tool) => typeof tool !== 'string' || !/^[a-z0-9_]+$/.test(tool))
    ) {
      throw new Error(`${label}: tools debe ser una lista de nombres de herramienta`);
    }
    return { event: raw.event, context, tools: [...new Set(raw.tools)] };
  });
}

function loadAgentProfile(slug, baseInstructions = '') {
  if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(slug)) {
    throw new Error('Slug de agente inválido: usa el nombre de su carpeta, sin rutas');
  }
  const root = path.resolve(process.env.AGENTS_HOME || './agents');
  const directory = path.join(root, slug);
  const file = path.join(directory, 'agent.json');
  let metadata;
  const json = readText(file, root);
  try {
    metadata = JSON.parse(json);
  } catch (error) {
    throw new Error(`${file}: JSON inválido: ${error.message}`);
  }
  for (const field of ['name', 'slug', 'model', 'description']) {
    requiredText(metadata?.[field], field, file);
  }
  if (metadata.slug !== slug) {
    throw new Error(`${file}: el slug «${metadata.slug}» no coincide con la carpeta «${slug}»`);
  }
  const instructions = readText(path.join(directory, 'AGENTS.md'), directory);
  const soul = optionalText(path.join(directory, 'SOUL.md'), directory);
  const identity = optionalText(path.join(directory, 'IDENTITY.md'), directory);
  const user = optionalText(path.join(directory, 'USER.md'), directory);
  const skills = loadSkills(path.join(root, '_shared', 'skills'), root);
  for (const [name, skill] of loadSkills(path.join(directory, 'skills'), directory)) skills.set(name, skill);
  if (skills.size > MAX_SKILLS) throw new Error(`${directory}: supera el máximo de 256 skills`);
  return {
    name: metadata.name,
    slug,
    model: metadata.model,
    description: metadata.description,
    instructions: [baseInstructions, instructions].filter(Boolean).join('\n\n'),
    ...(soul ? { soul } : {}),
    ...(identity ? { identity } : {}),
    ...(user ? { user } : {}),
    skills,
    hooks: loadHooks(directory, directory),
    ...(Number.isFinite(metadata.onboarded_at) ? { onboarded_at: metadata.onboarded_at } : {}),
  };
}

function inlineText(value, label, max) {
  const text = String(value || '').trim().replace(/\s+/g, ' ');
  if (!text) throw new Error('Falta ' + label);
  if (text.length > max) throw new Error(label + ' excede ' + max + ' caracteres');
  if (ONBOARDING_SECRET_RE.test(text)) throw new Error(label + ' parece contener un secreto');
  return text;
}

function validateHouseRules(value) {
  const { validation } = require('./agent-shared');
  if (typeof value !== 'string' || value.length > MAX_HOUSE_RULES_CHARS) {
    throw validation(`Las reglas de la casa deben ser texto de hasta ${MAX_HOUSE_RULES_CHARS} caracteres`);
  }
  if (ONBOARDING_SECRET_RE.test(value)) throw validation('Las reglas de la casa parecen contener un secreto');
  return value.trim();
}

function savedProfileNeedsOnboarding(profile) {
  return Boolean(profile && !profile.instructions && !(profile.onboarded_at && profile.identity && profile.user));
}

function allowsPendingOnboardingSave(session, profile, tool) {
  return tool === 'profile_onboarding_save' && !session?.delegation &&
    savedProfileNeedsOnboarding(profile) && !profile.tools_deny?.includes(tool);
}

function validateOnboarding(params = {}) {
  if (params.confirmed !== true) throw new Error('El usuario debe confirmar explícitamente antes de guardar');
  return validateOnboardingContent(params);
}

function validateOnboardingContent(params = {}) {
  const raw = params.identity;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('identity debe ser un objeto');
  const identity = {
    name: inlineText(raw.name, 'el nombre del agente', 80),
    role: inlineText(raw.role, 'el rol del agente', 160),
    tone: inlineText(raw.tone, 'el tono del agente', 240),
    ...(raw.avatar ? { avatar: inlineText(raw.avatar, 'el avatar del agente', 32) } : {}),
  };
  const user = String(params.user || '').trim();
  if (!user) throw new Error('Faltan las preferencias del usuario');
  if (user.length > MAX_USER_CHARS) throw new Error('USER.md excede ' + MAX_USER_CHARS + ' caracteres');
  if (ONBOARDING_SECRET_RE.test(user)) throw new Error('USER.md parece contener un secreto');
  const lines = [
    '# Identidad del agente',
    '',
    '- Nombre: ' + identity.name,
    '- Rol: ' + identity.role,
    '- Tono: ' + identity.tone,
    ...(identity.avatar ? ['- Avatar: ' + identity.avatar] : []),
    '',
  ];
  return { identityMarkdown: lines.join('\n'), userMarkdown: user + '\n' };
}

function writeTextAtomic(file, content) {
  const temporary = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  try {
    fs.writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch { console.warn('No se pudo retirar el archivo temporal de perfiles.'); }
    throw error;
  }
}

function autonomyFile(root, session, create) {
  if (!session.profile || !/^[a-z0-9_-]+$/.test(session.profile.id) || !/^[a-z0-9_-]+$/.test(session.id)) return;
  let directory = root;
  for (const name of ['autonomy', session.profile.id, session.id]) {
    directory = path.join(directory, name);
    const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) return;
    if (!entry) {
      if (!create) return;
      fs.mkdirSync(directory);
    }
  }
  return path.join(directory, 'AUTONOMY.md');
}

function saveAutonomyDocument(root, session, markdown) {
  if (session.incognito) return;
  const file = autonomyFile(root, session, true);
  if (!file) return;
  const current = fs.lstatSync(file, { throwIfNoEntry: false });
  const expected = Buffer.from(markdown);
  if (current?.isFile() && current.size === expected.length && fs.readFileSync(file).equals(expected)) return;
  writeTextAtomic(file, markdown);
}

function removeAutonomyDocument(root, session) {
  const file = autonomyFile(root, session, false);
  if (file) fs.rmSync(file, { force: true });
}

function savePortableOnboarding(slug, data) {
  if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(slug)) throw new Error('Slug de agente inválido');
  const root = path.resolve(process.env.AGENTS_HOME || './agents');
  const directory = path.join(root, slug);
  const file = path.join(directory, 'agent.json');
  const metadata = JSON.parse(readText(file, root));
  writeTextAtomic(path.join(directory, 'IDENTITY.md'), data.identityMarkdown);
  writeTextAtomic(path.join(directory, 'USER.md'), data.userMarkdown);
  metadata.onboarded_at = Date.now();
  writeTextAtomic(file, JSON.stringify(metadata, null, 2) + '\n');
  return metadata.onboarded_at;
}

async function saveSessionOnboarding(sessionId, params) {
  const data = validateOnboarding(params);
  const { sessions } = require('./agent-shared');
  const session = (await sessions())[String(sessionId || '')];
  if (!session || !session.profile || !session.profile.id) throw new Error('Esta conversación no tiene un agente de perfil');
  if (session.profile.portable) {
    const onboardedAt = savePortableOnboarding(session.profile.id, data);
    return { saved: true, onboarded_at: onboardedAt };
  }
  const profile = await saveProfileOnboarding(session.profile.id, data);
  return { saved: true, onboarded_at: profile.onboarded_at };
}

function applyOnboardingDefaults(profile, { description, starter }) {
  if (description && !profile.description) profile.description = description;
  if (starter && !profile.starter) profile.starter = starter;
}

async function saveProfileOnboarding(profileId, data, extras = {}) {
  const { shared, ctx } = require('./agent-shared');
  const saved = await shared.state.harness.commit(async (tx) => {
    const doc = await tx.doc(shared.state.ProfilesDoc);
    const profile = doc.profiles[profileId];
    if (!profile) return null;
    const now = Date.now();
    profile.identity = data.identityMarkdown;
    profile.user = data.userMarkdown;
    applyOnboardingDefaults(profile, extras);
    profile.onboarded_at = now;
    profile.updated_at = now;
    return JSON.parse(JSON.stringify(profile));
  }, ctx());
  if (!saved) throw new Error('El agente ya no existe');
  return saved;
}

function resolvePortableProfile(registry, conversationId) {
  const entry = registry.get(conversationId);
  if (!entry) return null;
  if (entry.kind === 'loaded') return entry.profile;
  const profile = loadAgentProfile(entry.slug);
  registry.set(conversationId, { kind: 'loaded', profile });
  return profile;
}

async function resolveTargetSession(agent) {
  const { sessions, profiles, validation } = require('./agent-shared');
  const wanted = String(agent || '').trim();
  if (!wanted) throw validation('Indica el agente destino del encargo');
  const saved = await profiles();
  const exact = saved[wanted] || null;
  const named = Object.values(saved).filter(
    (profile) => String(profile.name || '').trim().toLowerCase() === wanted.toLowerCase(),
  );
  const profileId = exact ? exact.id : named.length === 1 ? named[0].id : null;
  const live = Object.values(await sessions()).filter((item) => !item.deleted && item.profile);
  let candidates;
  if (profileId) {
    candidates = live.filter((item) => item.profile.id === profileId);
  } else {
    if (named.length > 1) throw validation(`«${wanted}» coincide con varios agentes; usa su identificador`);
    candidates = live.filter(
      (item) =>
        item.profile.id === wanted ||
        String(item.profile.name || '').trim().toLowerCase() === wanted.toLowerCase(),
    );
    if (new Set(candidates.map((item) => item.profile.id)).size > 1) {
      throw validation(`«${wanted}» coincide con varios agentes; usa su identificador`);
    }
    if (!candidates.length) throw validation(`No se encontró un agente único con esa referencia: «${wanted}»`);
  }
  const target = candidates
    .slice()
    .sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0))[0];
  if (!target) {
    throw validation(`El agente «${(exact || named[0] || {}).name || wanted}» no tiene una conversación abierta`);
  }
  return target;
}

module.exports = {
  PROFILE_PROPOSAL_TOOL,
  profileProposal,
  DEFAULT_MAX_ROUTINES,
  DEFAULT_ROUTINE_MIN_MINUTES,
  validateRoutineLimits,
  validateHouseRules,
  saveAutonomyDocument,
  removeAutonomyDocument,
  loadAgentProfile,
  resolvePortableProfile,
  savedProfileNeedsOnboarding,
  allowsPendingOnboardingSave,
  saveSessionOnboarding,
  saveProfileOnboarding,
  validateOnboarding,
  validateOnboardingContent,
  savePortableOnboarding,
  resolveTargetSession,
};
