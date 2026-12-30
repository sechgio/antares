'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const {
  shared,
  bridge,
  ctx,
  notFound,
  validation,
  sessions,
  profiles: _profiles,
  commitSessions,
  planFromParams,
  readPlan,
  continuationContext,
  deleteSessionAndPlan,
  requireSession,
  conversation,
  dispatchTaskId,
  providerCallId,
} = require('./agent-shared');
const profileOptions = require('./agent-profile-options');
const providerRegistry = require('./agent-provider-registry');
const toolRegistry = require('./agent-tool-registry');
const agentWork = require('./agent-work');
const toolGating = require('./agent-tool-gating');
const toolDispatch = require('./agent-tool-dispatch');
const agentLoop = require('./agent-loop');
const messageAdmission = require('./agent-message-admission');
const projection = require('./agent-projection');
const { validateRules } = require('./agent-channels');
const { resolvePermission, validateToolRules } = require('./agent-tool-permissions');
const compactionPolicy = require('./agent-compaction');
const { compactionRegistry } = require('./agent-compaction-registry');
const { loadPi, selectStorage, settingsFor } = require('./agent-pi-runtime');
const { initialToolsForModel, suggestedWebTools } = require('./agent-prompt-budget');
const { noteDbOp, flushDbOps } = require('./turn-log');
const {
  loadAgentProfile,
  resolvePortableProfile,
  saveProfileOnboarding,
  validateOnboardingContent,
  validateRoutineLimits,
  validateHouseRules,
} = require('./agent-profiles');
const { clearAutonomy, refreshAutonomy } = require('./agent-autonomy');
const { SKILLS_GUIDE, agentInstructions, legacyNotes } = require('./agent-prompts');

const MAX_MESSAGE_CHARS = 12_000;
const MAX_REQUEST_ID_CHARS = 100;
const ATTACHMENT_TTL_MS = 60 * 60 * 1000;
const MAX_ATTACHMENTS = 20;
const MAX_PASTED_BYTES = 20 * 1024 * 1024;
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_INDEXED_SKILLS = 40;
function systemTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    console.warn('No se pudo detectar la zona horaria del equipo.');
    return '';
  }
}

function profileOnboardingPrompt(timeZone = systemTimeZone()) {
  return (
    'El usuario creó este agente sin completar su presentación persistente. ' +
    'Antares envía este contexto para iniciarla; no es un mensaje visible del usuario. ' +
    'La presentación debe ser corta: una pregunta y un guardado. ' +
    'En tu primera respuesta saluda en una frase, preséntate con el nombre de este agente y haz la pregunta del propósito. ' +
    'Si ask_user está disponible, usa una sola llamada con un solo elemento en questions y sin encabezado: ' +
    'id «proposito», prompt «¿Para qué te gustaría usar este agente principalmente?» y options con label y description: ' +
    '«Programar y desplegar proyectos» (Escribe y revisa código, ejecuta las pruebas y publica los cambios), ' +
    '«Organizar archivos y documentos» (Ordena carpetas y genera documentos a partir de tus datos), ' +
    '«Investigar y resumir información» (Busca en la web y en tus archivos y entrega un resumen con fuentes), ' +
    '«Automatizar tareas repetitivas» (Convierte una tarea que repites en una rutina programada) y ' +
    '«Otra cosa» (Cuéntame la tarea en una frase). Si ask_user no está disponible, haz la pregunta en el chat y espera la respuesta. ' +
    'Si elige «Otra cosa», pide en una sola pregunta abierta qué tarea concreta quiere delegarte; no hagas más preguntas. ' +
    'No uses ninguna herramienta durante esta presentación salvo ask_user, profile_onboarding_save y connection_request. ' +
    'No preguntes datos que ya conoces o puedes deducir: el nombre es el de este agente; ' +
    'el rol sale de la tarea elegida; el tono por defecto es «directo y cercano»; el idioma es el del usuario' +
    (timeZone ? `; la zona horaria del sistema es ${timeZone}` : '') +
    '; la forma de trabajo por defecto es «actúa dentro del encargo y avisa al terminar; pregunta antes de lo irreversible». ' +
    'No pidas ni guardes secretos ni avatar. ' +
    'En cuanto conozcas la tarea, muestra en el chat un resumen de máximo cinco líneas (nombre, rol, tono, idioma, zona horaria y forma de trabajo) ' +
    'y llama de inmediato a profile_onboarding_save con confirmed=true, identity con name/role/tone ' +
    'y user con las preferencias estables en líneas «Clave: valor» (máximo 4000 caracteres). ' +
    'No hagas una pregunta de confirmación aparte: la tarjeta de aprobación de esa herramienta es la confirmación explícita del usuario. ' +
    'Esa herramienta valida y persiste IDENTITY.md y USER.md; no uses fs_write ni memoria para esto. ' +
    'Si el usuario rechaza la tarjeta, pregúntale en una frase qué quiere cambiar, ajusta el resumen y vuelve a llamarla. ' +
    'Si el guardado falla, di el error en una frase y no ofrezcas alternativas como la memoria. ' +
    'Tras guardar, si la tarea elegida depende de una app de Complementos que falta (correo, calendario, Drive, GitHub, Slack…) ' +
    'y connection_request está disponible, llámala una sola vez con esa app; el usuario puede omitirla. ' +
    'Termina proponiendo un primer encargo concreto para esa tarea, en una frase que el usuario pueda enviar tal cual, ' +
    'y no repitas esta presentación salvo que pida «rehacer presentación».'
  );
}
const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
const CANCELLED_NOTE =
  '⏹ Turno detenido por el usuario. Una herramienta ya iniciada puede seguir ejecutándose; ' +
  'comprueba su resultado antes de repetirla.';
const NOTICE_KIND = shared.NOTICE_KIND;

let _opening = null;

async function _loadDeps(current) {
  if (shared.deps?.current === current) return shared.deps;
  shared.deps = { ...await loadPi(current), bridge: require('./ipc-router')._callBackend };
  return shared.deps;
}

function _agentDir() {
  const { antaresUserData } = require('./canvas-assets');
  return antaresUserData('ai-agent');
}

function _dbPath() {
  return path.join(_agentDir(), 'agent.sqlite');
}

async function _open(options = {}) {
  if (_opening) return _opening;
  if (shared.state) return shared.state;
  _opening = (async () => {
    const dir = options.dir || _agentDir();
    const selected = selectStorage(options.storage, options.dbPath || _dbPath(), options.upgradeStorage);
    const { pi, ai, current } = await _loadDeps(selected.current);
    setBridge(options.bridge);
    fs.mkdirSync(dir, { recursive: true });
    const storage = await selected.open();
    const models = ai.createModels();
    const defineDoc = (definition) => pi.defineDoc({ ...definition, checkpointWhen: () => false });
    const SessionsDoc = defineDoc({
      kind: 'antares.agent.sessions',
      version: 1,
      scope: 'session',
      initial: () => ({ sessions: {} }),
    });
    const ProfilesDoc = defineDoc({
      kind: 'antares.agent.profiles',
      version: 1,
      scope: 'session',
      initial: () => ({ profiles: {} }),
    });
    const TasksDoc = defineDoc({
      kind: 'antares.agent.scheduled-tasks',
      version: 1,
      scope: 'session',
      initial: () => ({ tasks: {}, queues: {}, next_queue_seq: 1 }),
    });
    const SettingsDoc = defineDoc({
      kind: 'antares.agent.settings',
      version: 1,
      scope: 'session',
      initial: () => ({}),
    });
    const PolicyDoc = defineDoc({
      kind: 'antares.agent.policy',
      version: 1,
      scope: 'session',
      initial: () => ({ rules: {}, audit: [] }),
    });
    const WaitsDoc = defineDoc({
      kind: 'antares.agent.waits',
      version: 1,
      scope: 'session',
      initial: () => ({ waits: {} }),
    });
    const BudgetDoc = defineDoc({
      kind: 'antares.agent.budget',
      version: 1,
      scope: 'conversation',
      initial: () => ({ rounds: 0 }),
    });
    const RoomsDoc = defineDoc({
      kind: 'antares.agent.rooms',
      version: 1,
      scope: 'session',
      initial: () => ({ rooms: {} }),
    });
    const WorkDoc = defineDoc({
      kind: 'antares.agent.work',
      version: 1,
      scope: 'session',
      initial: () => require('./agent-work-policy').emptyDoc(),
    });
    const PlanDoc = defineDoc({
      kind: 'antares.agent.plans',
      version: 1,
      scope: 'session',
      initial: () => ({ plans: {} }),
    });
    const registry = pi.createRegistry();
    const settings = {
      steeringMode: 'all',
      ...settingsFor(current, options.settings),
      stream: { cacheRetention: 'long', ...(options.settings && options.settings.stream) },
      compaction:
        options.compaction || (options.settings && options.settings.compaction) || compactionPolicy.loadPolicy(dir),
      ...(options.retry ? { retry: options.retry } : {}),
    };
    const requestAttempts = new Map();
    providerRegistry.routeModelRequests(models, { ...pi.DEFAULT_RETRY_POLICY, ...settings.retry }, requestAttempts);
    const reader = compactionRegistry(pi, registry, settings.compaction, current);
    const harness = instrumentHarness(await pi.Harness.open(storage, { models, registry: reader, settings }, ctx()));
    shared.boot = crypto.randomUUID();
    shared.state = {
      harness,
      scanSubmissions: storage.scanSubmissions.bind(storage),
      models,
      requestAttempts,
      batches: new Map(),
      batchWindowMs: require('./agent-attention').windowFor(options),
      registry,
      SessionsDoc,
      ProfilesDoc,
      SkillUsageDoc: defineDoc({
        kind: 'antares.agent.skill-usage',
        version: 1,
        scope: 'session',
        initial: () => ({ stats: {} }),
      }),
      TasksDoc,
      SettingsDoc,
      PolicyDoc,
      WaitsDoc,
      BudgetDoc,
      RoomsDoc,
      WorkDoc,
      MessageAdmissionsDoc: messageAdmission.defineMessageAdmissions(pi),
      PlanDoc,
      compaction: settings.compaction,
      dir,
      ctx: ctx(),
      convIndex: shared.convToSession,
      portableProfiles: new Map(),
      automaticTools: new Set(),
    };
    const powerSaveBlocker = options.powerSaveBlocker || (process.versions.electron && require('electron').powerSaveBlocker);
    if (powerSaveBlocker) {
      shared.state.keepAwake = require('./agent-keep-awake').observeKeepAwake(shared.state, powerSaveBlocker, ctx());
      await shared.state.keepAwake.ready;
    }
    const policy = await harness.snapshot(PolicyDoc, ctx());
    shared.globalRules = { ...(policy && policy.rules ? policy.rules : {}) };
    shared.globalScopedRules = Array.isArray(policy && policy.scoped_rules) ? policy.scoped_rules.map((rule) => ({ ...rule })) : [];
    await ensurePersonalProfile(harness, ProfilesDoc);
    await _indexConversations();
    shared.state.stopIdleWrites = projection.observeIdleWrites(harness);
    if (process.versions.electron && process.platform === 'win32')
      shared.state.decisions = await require('./agent-decision-notifications').observeDecisions(shared.state);
    await messageAdmission.recoverAdmissions(shared.state);
    await _restoreExecutionContext();
    if (!options.skipImport) {
      await require('./agent-import').importLegacySessions(shared.state, options.importSourceDir);
    }
    harness.resume();
    require('./agent-tasks').start();
    return shared.state;
  })();
  try {
    return await _opening;
  } catch (error) {
    await shutdown();
    throw error;
  } finally {
    _opening = null;
  }
}

function loadStartupProvider(providers, { provider, model }) {
  const key = JSON.stringify([provider, model]);
  if (!providers.has(key)) providers.set(key, providerRegistry.ensureProvider(provider, model));
  return providers.get(key);
}

function setBridge(bridge) {
  shared.deps.bridge = bridge || require('./ipc-router')._callBackend;
}

async function _restoreExecutionContext() {
  await agentLoop.refreshTools();
  const { harness } = shared.state;
  const { pi } = shared.deps;
  const providers = new Map();
  for (const session of Object.values(await sessions())) {
    if (session.deleted) continue;
    if (session.profile?.portable) {
      shared.state.portableProfiles.set(session.conversationId, { kind: 'unloaded', slug: session.profile.id });
    }
    const live = await harness.snapshot(pi.LiveDoc, session.conversationId, ctx());
    const inbox = await harness.snapshot(pi.InboxDoc, session.conversationId, ctx());
    const pending = !!live?.run || !!inbox?.items.length;
    const providerReady = loadStartupProvider(providers, session);
    try {
      await providerReady;
    } catch (error) {
      if (pending) throw error;
    }
    await restoreWatcher(session, pending, live);
  }
}

async function restoreWatcher(session, pending, live) {
  if (pending || live?.compactions?.length) await projection.ensureWatcher(session);
  if (shared.deps.current && pending && !live?.run && live?.runFailure?.reason === 'aborted') {
    const conv = await conversation(session.id);
    await require('./agent-pi-queue').resumeAbortedQueue(conv, live.runFailure.taskId);
  }
}

function validateStoredToolRules(session) {
  if (session.tool_rules !== undefined) validateToolRules(session.tool_rules);
}

async function _indexConversations() {
  const doc = await shared.state.harness.snapshot(shared.state.SessionsDoc, ctx());
  for (const session of Object.values((doc && doc.sessions) || {})) {
    validateStoredToolRules(session);
    shared.convToSession.set(session.conversationId, session.id);
  }
}

const LEGACY_REASONING = ['minimal', 'low', 'medium', 'high'];

function toPublicSession(current) {
  const { conversationId, style, modules, memory_checkpoint, compaction_metrics, compaction_preferences,
    compaction_threshold_tokens, memory_exclusions, ...rest } = current;
  if (rest.approval_rules && typeof rest.approval_rules === 'object') {
    rest.approval_rules = { ...rest.approval_rules };
  }
  rest.reasoning_levels = rest.reasoning_levels
    ? [...rest.reasoning_levels]
    : providerRegistry.supportsReasoning(style, rest.model)
      ? LEGACY_REASONING
      : [];
  return JSON.parse(JSON.stringify(rest));
}

async function _syncListedReasoning() {
  const byProvider = new Map();
  for (const session of Object.values(await sessions())) {
    if (session.deleted) continue;
    const models = byProvider.get(session.provider) ?? new Map();
    byProvider.set(session.provider, models);
    models.set(session.model, [...(models.get(session.model) ?? []), session]);
  }
  await Promise.all([...byProvider].map(async ([provider, models]) => {
    for (const [model, listed] of models) {
      try {
        await providerRegistry.ensureProvider(provider, model);
        await Promise.all(listed.map((session) => _syncReasoning(session)));
      } catch {
        console.error('[agent] No se pudieron actualizar los niveles de razonamiento. Se conservan las conversaciones guardadas.');
      }
    }
  }));
}

async function sessionsList(params) {
  await _syncListedReasoning();
  const listed = Object.values(await sessions())
    .filter((s) => !s.deleted && !s.delegation?.handoff)
    .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  const result = listed.map(({ conversationId, legacy_id, deleted, import: _import, style, modules, ...rest }) => {
    if (rest.approval_rules && typeof rest.approval_rules === 'object') {
      rest.approval_rules = { ...rest.approval_rules };
    }
    return {
      ...rest,
      reasoning_levels: rest.reasoning_levels ?? (providerRegistry.supportsReasoning(style, rest.model) ? LEGACY_REASONING : []),
    };
  });
  if (params?.include_profile_activity === true) {
    const { mapWithConcurrency } = require('./autoimg-concurrency');
    await mapWithConcurrency(listed, 4, async (session, index) => {
      if (!session.profile?.id || session.delegation || session.incognito) return;
      const reply = await conversation(session.id)
        .then((conv) => projection.profileReply(conv, session.incognito_periods))
        .catch(() => {
          console.warn('No se pudo leer la última respuesta del Bot.');
          return null;
        });
      if (reply && !SECRET_RE.test(reply.text)) {
        result[index].last_reply = { text: providerRegistry.sanitizeProviderError(reply.text).slice(0, 240), at: reply.at };
      }
    });
  }
  return { sessions: result };
}

const MAX_PROFILES = 30;
const PERSONAL_ID = 'antares-personal';

async function ensurePersonalProfile(harness, ProfilesDoc) {
  await harness.commit(async (tx) => {
    const { profiles } = await tx.doc(ProfilesDoc);
    const now = Date.now();
    profiles[PERSONAL_ID] ??= {
      id: PERSONAL_ID, name: 'Asistente personal', description: 'Tu asistente para el trabajo diario.',
      role: 'explorer', instructions: 'Ayuda al usuario con sus tareas y respeta sus preferencias.',
      starter: '', tools: null, created_at: now, updated_at: now,
    };
    if (!Object.values(profiles).some((profile) => profile.primary)) profiles[PERSONAL_ID].primary = true;
  }, ctx());
}
const PROFILE_ROLES = new Set(['explorer', 'reviewer', 'worker']);
const MEMORY_SCOPES = new Set(['shared-read', 'own', 'none']);
const BROWSER_MODES = new Set(['auto', 'ephemeral', 'persistent']);
const MIN_DAILY_TOKENS = 1000;
const MAX_DAILY_TOKENS = 100_000_000;
const SECRET_RE =
  /(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|bearer\s+[A-Za-z0-9._~+/-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:password|contraseña|api[_ -]?key|token|secret)\s*[:=]\s*\S+)/i;

function _text(value, label, max, required = false) {
  const text = String(value ?? '').trim();
  if (required && !text) throw validation(`Indica ${label}`);
  if (text.length > max) throw validation(`${label[0].toUpperCase()}${label.slice(1)} excede ${max} caracteres`);
  if (SECRET_RE.test(text)) throw validation('Un agente no guarda contraseñas, claves ni tokens');
  return text;
}

function identityFields(params, existing) {
  const identity = _text(params.identity ?? existing?.identity, 'la identidad del agente (IDENTITY)', 4000);
  const soul = _text(params.soul ?? existing?.soul, 'la personalidad (SOUL)', 4000);
  const user = _text(params.user ?? existing?.user, 'las preferencias del usuario (USER)', 4000);
  return { ...(identity ? { identity } : {}), ...(soul ? { soul } : {}), ...(user ? { user } : {}) };
}

function profilesResponse({ profiles = {}, accepted_proposals } = {}) {
  return {
    profiles: Object.values(profiles).sort((a, b) => a.name.localeCompare(b.name, 'es')),
    ...(accepted_proposals ? { accepted_proposals } : {}),
  };
}

async function profilesList() {
  return profilesResponse(await shared.state.harness.snapshot(shared.state.ProfilesDoc, ctx()));
}

async function profileModel(raw) {
  if (!raw || typeof raw.provider !== 'string' || typeof raw.model !== 'string') {
    throw validation('Cada modelo debe indicar proveedor y modelo');
  }
  const provider = _text(raw.provider, 'un proveedor', 120, true);
  const model = _text(raw.model, 'un modelo', 120, true);
  if ([provider, model].some((value) => /^xai-[a-z0-9_-]{20,}$/i.test(value))) {
    throw validation('Un agente no guarda contraseñas, claves ni tokens');
  }
  await providerRegistry.ensureProvider(provider, model);
  return { provider, model };
}

function readProposalId({ id, proposal_id: proposalId }) {
  if (proposalId !== undefined && (id !== undefined || typeof proposalId !== 'string'
    || !/^[a-f0-9]{64}(?![\s\S])/.test(proposalId))) {
    throw validation('La propuesta solo se admite al crear un agente');
  }
  return proposalId;
}

const PORTABLE_WORKFLOW = Symbol('portable workflow import');

async function persistProfile(tx, profile, existing, params, proposalId) {
  const doc = await tx.doc(shared.state.ProfilesDoc);
  const accepted = proposalId && doc.accepted_proposals?.[proposalId];
  if (accepted) {
    if (!doc.profiles[accepted]) throw notFound('El agente de esta propuesta fue borrado');
    return JSON.parse(JSON.stringify(doc.profiles[accepted]));
  }
  const current = doc.profiles[profile.id];
  if (existing && !current) throw notFound('El agente ya no existe');
  if (current?.primary && !profile.primary) throw validation('Elige otro Bot principal antes de cambiar este.');
  if (!existing && Object.keys(doc.profiles).filter((id) => id !== PERSONAL_ID).length >= MAX_PROFILES) {
    throw validation(`Ya tienes ${MAX_PROFILES} agentes; borra alguno antes de crear otro`);
  }
  const maxRoutines = params.max_routines === undefined ? current?.max_routines : params.max_routines;
  const routineMinMinutes = params.routine_min_minutes === undefined ? current?.routine_min_minutes : params.routine_min_minutes;
  if (maxRoutines != null) profile.max_routines = maxRoutines;
  if (routineMinMinutes != null) profile.routine_min_minutes = routineMinMinutes;
  const { normalizeSettings } = require('./agent-proactive');
  try {
    const proactive = params.proactive === undefined
      ? current?.proactive ?? (!current ? normalizeSettings(undefined, 'light') : undefined)
      : normalizeSettings(params.proactive, current ? 'off' : 'light', current?.proactive);
    if (proactive) profile.proactive = proactive;
    if (proactive?.level === 'active') {
      profile.proactive_since = current?.proactive?.level === 'active'
        ? (current.proactive_since ?? current.created_at)
        : profile.updated_at;
    }
  } catch (error) {
    throw validation(error.message);
  }
  Object.assign(profile, identityFields(params, current), profileOptions.fields(params, current, _text, _takeAttachments));
  const houseRules = params.house_rules === undefined ? current?.house_rules : validateHouseRules(params.house_rules);
  if (houseRules) profile.house_rules = houseRules;
  if (current?.onboarded_at) profile.onboarded_at = current.onboarded_at;
  const workflow = params[PORTABLE_WORKFLOW] ?? current?.workflow_template;
  if (workflow) profile.workflow_template = workflow;
  claimPrimary(doc, profile);
  doc.profiles[profile.id] = profile;
  if (proposalId) doc.accepted_proposals = { ...doc.accepted_proposals, [proposalId]: profile.id };
  return profile;
}

const BOT_MASCOT_IDS = ['', 'A1', 'B1', 'D1', 'E1', 'F1', 'G1', 'H1', 'H2', 'I1', 'J1', 'K2', 'L2', 'M1', 'N1', 'O1', 'P3', 'Q1', 'R3', 'S2', 'T1'];

function validateProfileAppearance(params) {
  if (
    params.color !== undefined &&
    (typeof params.color !== 'string' || !/^(?:#[0-9a-fA-F]{6})?(?![\s\S])/.test(params.color))
  ) {
    throw validation('El color debe ser hexadecimal o automático');
  }
  if (params.mascot !== undefined && !BOT_MASCOT_IDS.includes(params.mascot)) {
    throw validation('La mascota no existe');
  }
}

function collaborationFields(params, existing) {
  const share = params.share_chats === undefined ? existing?.share_chats === true : params.share_chats;
  const primary = params.primary === undefined ? existing?.primary === true : params.primary;
  if (typeof share !== 'boolean') throw validation('Indica si otros Bots pueden leer las conversaciones del agente');
  if (typeof primary !== 'boolean') throw validation('Indica si el agente es el Bot principal');
  return { ...(share ? { share_chats: true } : {}), ...(primary ? { primary: true } : {}) };
}

function claimPrimary(doc, profile) {
  if (!profile.primary) return;
  for (const other of Object.values(doc.profiles)) if (other.id !== profile.id) delete other.primary;
}

function profileAppearance(params, existing) {
  const color = params.color ?? existing?.color;
  const mascot = params.mascot ?? existing?.mascot;
  return { ...(color ? { color } : {}), ...(mascot ? { mascot } : {}) };
}

async function profileSave(params = {}) {
  const proposalId = readProposalId(params);
  validateProfileAppearance(params);
  const tools = params.tools;
  if (
    tools !== null &&
    tools !== undefined &&
    (!Array.isArray(tools) || tools.some((name) => typeof name !== 'string'))
  ) {
    throw validation('Las herramientas deben ser una lista o «todas»');
  }
  const existing = params.id ? (await _profiles())[String(params.id)] : null;
  if (params.id && !existing) throw notFound('El agente ya no existe');
  const routineTemplate = params.routine_template ?? existing?.routine_template;
  if (routineTemplate !== undefined && routineTemplate !== require('../shared/agent-field-report.json').id)
    throw validation('La plantilla de rutina no está disponible.');
  const deny = params.tools_deny === undefined ? existing?.tools_deny || [] : params.tools_deny;
  if (!Array.isArray(deny) || deny.some((name) => typeof name !== 'string')) {
    throw validation('Las herramientas bloqueadas deben ser una lista');
  }
  if (Array.isArray(tools) || deny.length) {
    const available = new Set((await toolRegistry.allToolSpecs()).map((tool) => tool.name));
    if ([...(tools || []), ...deny].some((name) => !available.has(name)))
      throw validation('La selección contiene herramientas no disponibles');
  }
  const role = params.role === undefined ? existing?.role || 'explorer' : String(params.role);
  if (!PROFILE_ROLES.has(role)) throw validation('Rol de agente no válido: usa explorer, reviewer o worker');
  const memoryScope =
    params.memory_scope === undefined ? existing?.memory_scope || 'shared-read' : String(params.memory_scope);
  if (!MEMORY_SCOPES.has(memoryScope)) throw validation('Alcance de memoria no válido: usa shared-read, own o none');
  const browserMode =
    params.browser_mode === undefined ? existing?.browser_mode || 'auto' : String(params.browser_mode);
  if (!BROWSER_MODES.has(browserMode))
    throw validation('Modo del navegador no válido: usa auto, ephemeral o persistent');
  const dailyTokens = params.daily_tokens === undefined ? (existing?.daily_tokens ?? null) : params.daily_tokens;
  if (
    dailyTokens !== null &&
    (!Number.isInteger(dailyTokens) || dailyTokens < MIN_DAILY_TOKENS || dailyTokens > MAX_DAILY_TOKENS)
  ) {
    throw validation(
      `El presupuesto diario debe estar entre ${MIN_DAILY_TOKENS} y ${MAX_DAILY_TOKENS} tokens, o vacío para no limitarlo`,
    );
  }
  validateRoutineLimits(params);
  const dreaming = params.dreaming === undefined ? existing?.dreaming === true : params.dreaming;
  const dailyUsd = params.daily_usd === undefined ? (existing?.daily_usd ?? null) : params.daily_usd;
  if (dailyUsd !== null && (!Number.isFinite(dailyUsd) || dailyUsd <= 0)) {
    throw validation('El presupuesto diario en USD debe ser mayor que cero o quedar vacío');
  }
  if (typeof dreaming !== 'boolean') throw validation('Indica si el agente consolida su memoria cada noche');
  const recencyHalfLife =
    params.recency_half_life_days === undefined ? (existing?.recency_half_life_days ?? 14) : params.recency_half_life_days;
  if (!Number.isInteger(recencyHalfLife) || recencyHalfLife < 1 || recencyHalfLife > 365) {
    throw validation('La vida media de recencia debe ser un entero entre 1 y 365 días');
  }
  const rawModel = params.model === undefined ? (existing?.model ?? null) : params.model;
  let agentModel = null;
  if (rawModel !== null) {
    if (typeof rawModel !== 'object' || Array.isArray(rawModel)) {
      throw validation('El modelo del agente debe indicar proveedor y modelo');
    }
    const provider = _text(rawModel.provider, 'un proveedor', 120, true);
    const modelId = _text(rawModel.model, 'un modelo', 120, true);
    await providerRegistry.ensureProvider(provider, modelId);
    agentModel = { provider, model: modelId };
  }
  let fallbackModels = existing?.fallback_models;
  if (params.fallback_models !== undefined) {
    const backups = params.fallback_models;
    if (!Array.isArray(backups) || backups.length > 3) throw validation('Elige hasta tres modelos de respaldo');
    fallbackModels = [];
    for (const backup of backups) fallbackModels.push(await profileModel(backup));
  }
  const internalModel = params.internal_model === undefined
    ? existing?.internal_model
    : params.internal_model === null ? null : await profileModel(params.internal_model);
  const now = Date.now();
  const profile = {
    id: existing ? existing.id : crypto.randomBytes(6).toString('hex'),
    name: _text(params.name, 'un nombre', 60, true),
    ...profileAppearance(params, existing),
    description: _text(params.description, 'la descripción', 200),
    role,
    instructions: _text(params.instructions, 'las instrucciones', 16_000),
    starter: _text(params.starter, 'el mensaje inicial', 500),
    tools: Array.isArray(tools) ? [...new Set(tools)] : null,
    ...(deny.length ? { tools_deny: [...new Set(deny)] } : {}),
    ...(memoryScope !== 'shared-read' ? { memory_scope: memoryScope } : {}),
    ...(browserMode !== 'auto' ? { browser_mode: browserMode } : {}),
    ...(dailyTokens !== null ? { daily_tokens: dailyTokens } : {}),
    ...(dailyUsd !== null ? { daily_usd: dailyUsd } : {}),
    ...(dreaming ? { dreaming: true } : {}),
    ...(recencyHalfLife !== 14 ? { recency_half_life_days: recencyHalfLife } : {}),
    ...(agentModel ? { model: agentModel } : {}),
    ...(fallbackModels?.length ? { fallback_models: fallbackModels } : {}),
    ...(internalModel ? { internal_model: internalModel } : {}),
    ...(routineTemplate ? { routine_template: routineTemplate } : {}),
    ...collaborationFields(params, existing),
    created_at: existing ? existing.created_at : now,
    updated_at: now,
  };
  const saved = await shared.state.harness.commit((tx) => persistProfile(tx, profile, existing, params, proposalId), ctx());
  if (params.house_rules !== undefined) {
    const conversations = await profileConversations(saved.id);
    const current = (await _profiles())[saved.id];
    if (current) conversations.forEach((session) => refreshAutonomy(session, current));
  }
  return { profile: saved };
}

async function profileOnboard(params = {}) {
  const id = String(params.id || '');
  if (!(await _profiles())[id]) throw notFound('El agente ya no existe');
  let data;
  try {
    data = validateOnboardingContent({ identity: params.identity, user: params.user });
  } catch (error) {
    throw validation(error.message);
  }
  const extras = {
    description: typeof params.description === 'string' ? params.description.trim().slice(0, 300) : '',
    starter: typeof params.starter === 'string' ? params.starter.trim().slice(0, 2000) : '',
  };
  return { profile: await saveProfileOnboarding(id, data, extras) };
}

async function profileConversations(id) {
  return Object.values(await sessions()).filter((session) => session.profile?.id === id && !session.profile.portable);
}

async function profileDelete(params = {}) {
  const id = String(params.id || '');
  let removed = false;
  await shared.state.harness.commit(async (tx) => {
    const doc = await tx.doc(shared.state.ProfilesDoc);
    if (id === PERSONAL_ID || doc.profiles[id]?.primary) throw validation('Este agente no se puede borrar.');
    removed = Boolean(doc.profiles[id]);
    delete doc.profiles[id];
    if (doc.usage) delete doc.usage[id];
    if (doc.dreaming) delete doc.dreaming[id];
    if (removed) await require('./agent-tasks').cancelOrphanedRoutines(shared.state, tx);
  }, ctx());
  if (!removed) throw notFound('El agente ya no existe');
  (await profileConversations(id)).forEach(clearAutonomy);
  require('./agent-file-watcher').syncWatchers().catch(() => console.warn('No se pudo sincronizar la vigilancia de archivos.'));
  await (shared.browser || require('./agent-browser')).clearProfileStorage(id);
  return { deleted: true, id };
}

async function templateExport(params = {}) {
  const id = String(params.id || '');
  const profile = (await _profiles())[id];
  if (!profile) throw notFound('El agente ya no existe');
  await require('./agent-workflow-template').ensureProvenWorkflow(profile);
  return exportProfileTemplate(profile, params.include_user === true);
}

function exportProfileTemplate(profile, includeUser) {
  try {
    return {
      template: require('./agent-profile-templates').exportTemplate(profile, { includeUser }),
    };
  } catch (error) {
    throw validation(error.message);
  }
}

async function templateImport(params = {}) {
  const templates = require('./agent-profile-templates');
  let validated;
  try {
    validated = templates.validateTemplate(params.template);
  } catch (error) {
    throw validation(error.message);
  }
  return profileSave(templateProfileParams(validated));
}

function templateProfileParams(validated) {
  const { workflow_template, ...profile } = validated;
  if (!workflow_template) return profile;
  return {
    ...profile,
    [PORTABLE_WORKFLOW]: workflow_template,
    role: 'reviewer',
    memory_scope: 'own',
    proactive: { level: 'off' },
  };
}

async function sessionDefaults(params, savedProfile) {
  const requested = typeof params.model === 'string' ? params.model : '';
  const preset = !requested && savedProfile?.model;
  const provider = preset ? preset.provider : params.provider;
  if (typeof provider !== 'string' || !provider) throw validation('Falta el parámetro provider');
  return { provider, info: await providerRegistry.providerInfo(provider), requested: preset ? preset.model : requested };
}

async function sessionCreate(params = {}) {
  const savedProfile = params.profile_id ? (await _profiles())[String(params.profile_id)] : null;
  const { provider, info, requested } = await sessionDefaults(params, savedProfile);
  const portableProfile = params.profile_id && !savedProfile ? loadAgentProfile(String(params.profile_id)) : null;
  const profile = savedProfile || (portableProfile && { ...portableProfile, id: portableProfile.slug });
  const model = (requested || portableProfile?.model || String(info.default_model || '')).slice(0, 120);
  const title = String(params.title || (profile && profile.name) || '').slice(0, 120);
  await Promise.all([agentLoop.refreshTools(), providerRegistry.ensureProvider(provider, model)]);
  const levels = await providerRegistry.reasoningLevels(provider, model);
  const needsOnboarding = Boolean(!savedProfile && portableProfile && !portableProfile.onboarded_at);
  const instructions = agentInstructions(profile);
  const conv = await shared.state.harness.createConversation(
    {
      ownership: { kind: 'ownerless' },
      agent: { model: { provider, modelId: model }, thinkingLevel: providerRegistry.thinkingLevelFor(levels), instructions },
    },
    ctx(),
  );
  const initialTools = await initialToolsForModel(profile, [...shared.toolSpecs.values()], shared.state.models.getModel(provider, model));
  const tools = initialTools && needsOnboarding && !profile?.tools_deny?.includes('profile_onboarding_save')
    ? [...new Set([...initialTools, 'profile_onboarding_save'])]
    : initialTools;
  await conv.configure({ tools: agentWork.toolSelection(tools, !profile) }, ctx());
  const now = Date.now();
  const session = {
    id: crypto.randomBytes(6).toString('hex'),
    conversationId: conv.id,
    title: title || 'Conversación',
    ...(params.title && { title_origin: 'manual' }),
    provider,
    model,
    style: info.style || 'openai_chat',
    created_at: now,
    updated_at: now,
    last_error: null,
    reasoning_levels: levels,
    ...(profile
      ? { profile: { id: profile.id, name: profile.name, ...(portableProfile ? { portable: true } : {}) } }
      : {}),
  };
  setMemoryMode(session, params.memory_mode);
  if (params.incognito === true) {
    session.incognito = true;
    session.incognito_periods = [[now]];
  }
  await profileOptions.createSessionWithFolders(session.id, savedProfile, () => commitSessions((map) => {
    map[session.id] = session;
  }));
  if (portableProfile) shared.state.portableProfiles.set(conv.id, { kind: 'loaded', profile: portableProfile });
  rememberToolMode(session, null);
  shared.convToSession.set(conv.id, session.id);
  refreshAutonomy(session, profile);
  if (needsOnboarding) {
    try {
      await projection.ensureWatcher(session);
      await conv.submit(
        {
          type: 'input',
          content: [{ type: 'text', text: `${shared.CONTEXT_MARKER}\n${profileOnboardingPrompt()}` }],
          requestId: `profile-onboarding:${session.id}`,
          whenBusy: 'followUp',
        },
        ctx(),
      );
    } catch (error) {
      console.error(
        `[agent] no se pudo iniciar el onboarding: ${providerRegistry.sanitizeProviderError(String(error?.message || error))}`,
      );
    }
  }
  return { session: toPublicSession(session) };
}

async function sessionRename(params) {
  const sessionId = String((params && params.id) || '');
  await requireSession(sessionId);
  const title = String(params.title || '')
    .trim()
    .slice(0, 120);
  if (!title) throw validation('Indica un nombre para la conversación');
  let renamed;
  await commitSessions((map) => {
    map[sessionId].title = title;
    map[sessionId].title_origin = 'manual';
    renamed = toPublicSession(map[sessionId]);
  });
  return { session: renamed };
}

async function sessionModelSet(params) {
  const sessionId = _text(params.id, 'la conversación', 120, true);
  const provider = _text(params.provider, 'un proveedor', 120, true);
  const model = _text(params.model, 'un modelo', 120, true);
  const session = await requireSession(sessionId);
  const info = await providerRegistry.providerInfo(provider);
  await providerRegistry.ensureProvider(provider, model);
  const levels = await providerRegistry.reasoningLevels(provider, model);
  const { pi } = shared.deps;
  return shared.state.harness.commit(async (tx) => {
    const live = await tx.doc(pi.LiveDoc, session.conversationId);
    const inbox = await tx.doc(pi.InboxDoc, session.conversationId);
    if (live.run || inbox.items.length) throw validation('Espera a que termine el turno para cambiar de modelo');
    const doc = await tx.doc(shared.state.SessionsDoc);
    const current = doc.sessions[sessionId];
    if (!current || current.deleted) throw notFound(`Conversación no encontrada: ${sessionId}`);
    await pi.configure(tx, session.conversationId, {
      model: { provider, modelId: model },
      thinkingLevel: providerRegistry.thinkingLevelFor(levels, current.reasoning_effort),
    });
    current.provider = provider;
    current.model = model;
    current.style = info.style || 'openai_chat';
    current.reasoning_levels = levels;
    current.updated_at = Date.now();
    return { session: toPublicSession(current) };
  }, ctx());
}

async function sessionReasoningSet(params) {
  const sessionId = _text(params.id, 'la conversación', 120, true);
  const effort = params.reasoning_effort;
  if (!providerRegistry.REASONING_EFFORTS.includes(effort)) throw validation('Nivel de razonamiento no válido');
  const session = await requireSession(sessionId);
  await providerRegistry.ensureProvider(session.provider, session.model);
  const levels = await providerRegistry.reasoningLevels(session.provider, session.model);
  const { pi } = shared.deps;
  return shared.state.harness.commit(async (tx) => {
    const live = await tx.doc(pi.LiveDoc, session.conversationId);
    const inbox = await tx.doc(pi.InboxDoc, session.conversationId);
    if (live.run || inbox.items.length) throw validation('Espera a que termine el turno para cambiar el razonamiento');
    const doc = await tx.doc(shared.state.SessionsDoc);
    const current = doc.sessions[sessionId];
    if (!current || current.deleted) throw notFound(`Conversación no encontrada: ${sessionId}`);
    await pi.configure(tx, session.conversationId, { thinkingLevel: providerRegistry.thinkingLevelFor(levels, effort) });
    current.reasoning_effort = effort;
    current.reasoning_levels = levels;
    current.updated_at = Date.now();
    return { session: toPublicSession(current) };
  }, ctx());
}

const { setMemoryMode, effectiveScope, blocksLearning } = require('./agent-session-memory');

async function sessionIncognitoSet(params) {
  const sessionId = _text(params.id, 'la conversación', 120, true);
  if (typeof params.incognito !== 'boolean') throw validation('El modo incógnito debe ser verdadero o falso');
  const session = await requireSession(sessionId);
  const { pi } = shared.deps;
  return shared.state.harness.commit(async (tx) => {
    const live = await tx.doc(pi.LiveDoc, session.conversationId);
    const inbox = await tx.doc(pi.InboxDoc, session.conversationId);
    if (live.run || inbox.items.length) throw validation('Espera a que termine el turno para cambiar el modo incógnito');
    const doc = await tx.doc(shared.state.SessionsDoc);
    const current = doc.sessions[sessionId];
    if (!current || current.deleted) throw notFound(`Conversación no encontrada: ${sessionId}`);
    setMemoryMode(current, params.memory_mode);
    if (params.incognito && !current.incognito) {
      current.incognito = true;
      current.incognito_periods = [...(current.incognito_periods || []), [Date.now()]];
    } else if (!params.incognito && current.incognito) {
      delete current.incognito;
      const periods = current.incognito_periods || [[0]];
      current.incognito_periods = [...periods.slice(0, -1), [periods.at(-1)?.[0] || 0, Date.now()]];
    }
    current.updated_at = Date.now();
    return { session: toPublicSession(current) };
  }, ctx());
}

async function sessionPermissionsSet(params) {
  const sessionId = _text(params.id, 'la conversación', 120, true);
  const mode = params.permission_mode;
  if (!['ask', 'auto', 'full'].includes(mode)) throw validation('Modo de permisos no válido');
  const session = await requireSession(sessionId);
  const { pi } = shared.deps;
  const result = await shared.state.harness.commit(async (tx) => {
    const live = await tx.doc(pi.LiveDoc, session.conversationId);
    const inbox = await tx.doc(pi.InboxDoc, session.conversationId);
    if (live.run || inbox.items.length) throw validation('Espera a que termine el turno para cambiar los permisos');
    const doc = await tx.doc(shared.state.SessionsDoc);
    const current = doc.sessions[sessionId];
    if (!current || current.deleted) throw notFound(`Conversación no encontrada: ${sessionId}`);
    current.permission_mode = mode;
    current.updated_at = Date.now();
    return { session: toPublicSession(current) };
  }, ctx());
  await refreshSessionAutonomy(session);
  return result;
}

async function refreshSessionAutonomy(session) {
  if (!session.profile) return;
  const current = (await sessions())[session.id];
  const portable = shared.state.portableProfiles.get(session.conversationId);
  const profile = await toolRegistry.sessionProfile(current);
  refreshAutonomy(current, profile || portable?.profile);
}

function auditRules(audit, before, after, scope, sessionId) {
  const list = Array.isArray(audit) ? audit : [];
  const channels = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  for (const channel of channels) {
    const from = before && before[channel] ? before[channel] : null;
    const to = after && after[channel] ? after[channel] : null;
    if (from === to) continue;
    list.push({
      id: crypto.randomUUID(),
      at: Date.now(),
      scope,
      channel,
      from,
      to,
      ...(sessionId ? { session_id: sessionId } : {}),
    });
  }
  return list.slice(-200);
}

async function policyState() {
  const doc = await shared.state.harness.snapshot(shared.state.PolicyDoc, ctx());
  return {
    rules: { ...((doc && doc.rules) || {}) },
    scoped_rules: Array.isArray(doc && doc.scoped_rules) ? doc.scoped_rules.map((rule) => ({ ...rule })) : [],
    audit: Array.isArray(doc && doc.audit) ? doc.audit.slice(-50).map((entry) => ({ ...entry })) : [],
  };
}

async function settingsGet() {
  const { harness, SettingsDoc } = shared.state;
  const settings = await harness.snapshot(SettingsDoc, ctx());
  return publicSettings(settings);
}

function publicSettings(settings) {
  return {
    keep_awake: settings?.keep_awake !== false,
    ...(settings?.proactive_daily_turns !== undefined ? { proactive_daily_turns: settings.proactive_daily_turns } : {}),
  };
}

function validateDailyTurns(proactive_daily_turns) {
  const { MAX_DAILY_TURNS } = require('./agent-proactive');
  if (proactive_daily_turns !== undefined
    && (!Number.isInteger(proactive_daily_turns) || proactive_daily_turns < 0 || proactive_daily_turns > MAX_DAILY_TURNS)) {
    throw validation(`El máximo diario debe estar entre 0 y ${MAX_DAILY_TURNS} turnos`);
  }
}

async function settingsSet({ keep_awake, proactive_daily_turns }) {
  const { harness, SettingsDoc } = shared.state;
  validateDailyTurns(proactive_daily_turns);
  return harness.commit(async function updateSettings(tx) {
    const settings = await tx.doc(SettingsDoc);
    if (keep_awake !== undefined) settings.keep_awake = keep_awake;
    if (proactive_daily_turns !== undefined) settings.proactive_daily_turns = proactive_daily_turns;
    return publicSettings(settings);
  }, ctx());
}

async function runGraph() {
  const { pi } = shared.deps;
  const all = Object.values(await sessions()).filter((session) => !session.deleted);
  const liveStates = new Map();
  for (const session of all) {
    const live = await shared.state.harness.snapshot(pi.LiveDoc, session.conversationId, ctx());
    const inbox = await shared.state.harness.snapshot(pi.InboxDoc, session.conversationId, ctx());
    liveStates.set(session.id, {
      run: live && live.run ? live.run : null,
      inboxPending: !!(inbox && inbox.items && inbox.items.length),
    });
  }
  return require('./agent-run-graph').buildRunGraph(all.map(toPublicSession), liveStates);
}

function parseScopedRules(params) {
  if (params.scoped_rules === undefined) return null;
  try {
    return require('./agent-policy-engine').validateScopedRules(params.scoped_rules);
  } catch (err) {
    throw validation(String((err && err.message) || err));
  }
}

async function policyRulesSet(params) {
  let rules = null;
  if (params.rules !== undefined) {
    try {
      rules = validateRules(params.rules);
    } catch (err) {
      throw validation(String((err && err.message) || err));
    }
  }
  const scopedRules = parseScopedRules(params);
  if (rules === null && scopedRules === null) throw validation('Indica las reglas de canal o las reglas con alcance');
  if ([...shared.live.values()].some((live) => live.run || (live.inbox || []).length)) {
    throw validation('Espera a que terminen los turnos para cambiar las reglas globales');
  }
  const result = await shared.state.harness.commit(async (tx) => {
    const doc = await tx.doc(shared.state.PolicyDoc);
    const before = { ...(doc.rules || {}) };
    if (rules !== null) doc.rules = Object.keys(rules).length ? { ...rules } : {};
    if (scopedRules !== null) doc.scoped_rules = scopedRules;
    doc.audit = auditRules(doc.audit, before, doc.rules, 'global');
    return {
      rules: { ...doc.rules },
      scoped_rules: Array.isArray(doc.scoped_rules) ? doc.scoped_rules.map((rule) => ({ ...rule })) : [],
      audit: doc.audit.slice(-50).map((entry) => ({ ...entry })),
    };
  }, ctx());
  shared.globalRules = { ...result.rules };
  shared.globalScopedRules = result.scoped_rules.map((rule) => ({ ...rule }));
  return result;
}

async function saveSessionRule(sessionId, channel, rule) {
  let nextRules;
  try {
    nextRules = validateRules({ [channel]: rule });
  } catch (err) {
    throw validation(String((err && err.message) || err));
  }
  const result = await shared.state.harness.commit(async (tx) => {
    const doc = await tx.doc(shared.state.SessionsDoc);
    const current = doc.sessions[sessionId];
    if (!current || current.deleted) throw notFound(`Conversación no encontrada: ${sessionId}`);
    const before = { ...(current.approval_rules || {}) };
    const merged = { ...before, ...nextRules };
    let validated;
    try {
      validated = validateRules(merged);
    } catch (err) {
      throw validation(String((err && err.message) || err));
    }
    current.approval_rules = validated;
    current.updated_at = Date.now();
    const policy = await tx.doc(shared.state.PolicyDoc);
    policy.audit = auditRules(policy.audit, before, validated, 'session', sessionId);
    return { audit: policy.audit.slice(-50).map((entry) => ({ ...entry })) };
  }, ctx());
  return result.audit;
}

function parseSessionRules(params) {
  let toolRules;
  if (params.tool_rules !== undefined) {
    try {
      toolRules = validateToolRules(params.tool_rules);
    } catch (err) {
      throw validation(err.message);
    }
  }
  let rules = null;
  if (params.rules !== undefined) {
    try {
      rules = validateRules(params.rules);
    } catch (err) {
      throw validation(String((err && err.message) || err));
    }
  }
  const scopedRules = parseScopedRules(params);
  if (toolRules === undefined && rules === null && scopedRules === null) throw validation('Indica las reglas de canal o las reglas con alcance');
  return { toolRules, rules, scopedRules };
}

async function sessionRulesSet(params) {
  const sessionId = _text(params.id, 'la conversación', 120, true);
  const { toolRules, rules, scopedRules } = parseSessionRules(params);
  const session = await requireSession(sessionId);
  const { pi } = shared.deps;
  const result = await shared.state.harness.commit(async (tx) => {
    const live = await tx.doc(pi.LiveDoc, session.conversationId);
    const inbox = await tx.doc(pi.InboxDoc, session.conversationId);
    if (live.run || inbox.items.length) throw validation('Espera a que termine el turno para cambiar los permisos');
    const doc = await tx.doc(shared.state.SessionsDoc);
    const current = doc.sessions[sessionId];
    if (!current || current.deleted) throw notFound(`Conversación no encontrada: ${sessionId}`);
    const before = { ...(current.approval_rules || {}) };
    let savedRules = null;
    if (rules !== null) {
      savedRules = Object.keys(rules).length ? { ...rules } : null;
      if (savedRules) current.approval_rules = savedRules;
      else delete current.approval_rules;
    }
    if (toolRules) {
      validateStoredToolRules(current);
      if (toolRules.length) current.tool_rules = toolRules;
      else delete current.tool_rules;
    }
    if (scopedRules !== null) {
      if (scopedRules.length) current.scoped_rules = scopedRules;
      else delete current.scoped_rules;
    }
    const policy = await tx.doc(shared.state.PolicyDoc);
    policy.audit = auditRules(policy.audit, before, savedRules || before, 'session', sessionId);
    current.updated_at = Date.now();
    return {
      session: toPublicSession(current),
      audit: policy.audit.slice(-50).map((entry) => ({ ...entry })),
    };
  }, ctx());
  await refreshSessionAutonomy(session);
  return result;
}

async function _syncReasoning(session) {
  const levels = await providerRegistry.reasoningLevels(session.provider, session.model);
  if (JSON.stringify(levels) === JSON.stringify(session.reasoning_levels)) return;
  const { pi } = shared.deps;
  await shared.state.harness.commit(async (tx) => {
    const current = (await tx.doc(shared.state.SessionsDoc)).sessions[session.id];
    if (!current || current.deleted) return;
    await pi.configure(tx, session.conversationId, {
      thinkingLevel: providerRegistry.thinkingLevelFor(levels, current.reasoning_effort),
    });
    current.reasoning_levels = levels;
  }, ctx());
}

async function stopSessionActivity(sessionId) {
  const conv = await conversation(sessionId);
  const failures = [];
  const attempt = async (action, run) => {
    try {
      await run();
    } catch {
      failures.push(action);
    }
  };
  const abort = () => conv.abort(ctx(), { background: true });
  await Promise.all([
    attempt('cancelar delegaciones', () => require('./agent-tasks').cancelDelegations(sessionId))
      .then(() => attempt('detener la conversación', abort)),
    attempt('interrumpir el turno', abort),
  ]);
  const args = { session_id: sessionId };
  await attempt('denegar aprobaciones', () => bridge('agent_internal_approvals_deny_session', args));
  await attempt('revocar permisos', () => bridge('agent_internal_grants_revoke', args));
  await attempt('cancelar procesos', () => bridge('agent_internal_shell_jobs_cancel_session', args));
  await attempt('cancelar esperas', () => require('./agent-events').cancelSession(sessionId));
  if (failures.length) throw new Error(`No se pudo ${failures.join(', ')}. Reintenta el borrado.`);
}

function clearSessionOutputs(sessionId) {
  for (const [key, output] of shared.state.toolOutputs || []) {
    if (output.sessionId === sessionId) shared.state.toolOutputs.delete(key);
  }
}

async function sessionDelete(params) {
  const sessionId = String((params && params.id) || '');
  const session = await requireSession(sessionId);
  await stopSessionActivity(sessionId);
  const watcher = shared.watchers.get(session.conversationId);
  if (watcher) {
    await watcher.stop();
    shared.watchers.delete(session.conversationId);
  }
  await deleteSessionAndPlan(sessionId);
  clearSessionOutputs(sessionId);
  shared.state.memoryPrefixes?.delete(session.conversationId);
  shared.state.pendingCompactionMetrics?.delete(sessionId);
  require('./agent-browser').closeConversationSurface(sessionId);
  clearAutonomy(session);
  shared.live.delete(session.conversationId);
  shared.convToSession.delete(session.conversationId);
  shared.state.portableProfiles.delete(session.conversationId);
  shared.state.automaticTools.delete(sessionId);
  return { deleted: true, id: sessionId };
}

function activeSummaryHold(session) {
  return session.summary_hold || null;
}

function noteSummaryHold(messages, hold) {
  if (!hold) return;
  messages.push({
    role: 'assistant',
    content: compactionPolicy.holdNotice(hold),
    notice: true,
    ts: hold.at,
  });
}

function resumeTurnReady(running, pending, stopped, hold, session, planOpen) {
  return !running && pending.length === 0 && !stopped && !hold && (!!session.continuation || planOpen);
}

function resumeSummaryReady(running, pending, ready) {
  return !running && pending.length === 0 && ready;
}

function transcriptContext(session, context, credentialPasses) {
  return {
    ...(context?.temporary_grants?.length ? { temporary_grants: context.temporary_grants } : {}),
    ...(credentialPasses?.length ? { credential_passes: credentialPasses } : {}),
    modules: session.modules || [],
    files: (context && context.files) || [],
    accounts: (context && context.accounts) || [],
    workspace: (context && context.workspace) || null,
  };
}

async function messagesList(params, paged = false) {
  const sessionId = String((params && params.session_id) || '');
  const session = await requireSession(sessionId);
  const conv = await conversation(sessionId);
  await projection.observeTranscript(session);
  const revision = projection.liveFor(session.conversationId).transcriptRevision ?? 0;
  const partial = projection.projectPartial(session.conversationId);
  const transcript = async () => {
    const page = paged ? await projection.transcriptEntries(conv) : null;
    return { page, ...(await projection.projectMessages(conv, session, page?.entries)) };
  };
  const [initialTranscript, { artifacts, questions, panels, context }, delegations, handoffs, savedPlan, budget] =
    await Promise.all([
      transcript(),
      bridge('agent_internal_artifacts', { session_id: sessionId }),
      require('./agent-tasks').roster(sessionId),
      require('./agent-handoff').cards(sessionId),
      readPlan(sessionId),
      toolRegistry.sessionProfile(session).then((profile) => toolRegistry.profileBudget(profile)),
    ]);
  const currentPartial = projection.projectPartial(session.conversationId);
  const partialSettled = partial && currentPartial?.ts !== partial.ts;
  const { page, messages, pending, usage } = partialSettled ? await transcript() : initialTranscript;
  if (paged) {
    const queuedSteers = await projection.projectQueuedSteers(session.conversationId, messages.at(-1)?.ts ?? Date.now());
    messages.push(...queuedSteers);
  }
  if (!partialSettled && partial && !messages.some((m) => m.role === 'assistant' && m.ts === partial.ts)) {
    messages.push({ ...partial, ts: Date.now() });
  }
  const running = projection.isRunning(session.conversationId);
  const plan = _latestPlan(messages, savedPlan);
  const stopped = messages.at(-1)?.content.startsWith(CANCELLED_NOTE) === true;
  const planOpen = !!(plan && plan.steps.some((step) => step.status !== 'done'));
  const hold = activeSummaryHold(session);
  noteSummaryHold(messages, hold);
  const contextWindow = providerRegistry.contextWindowFor(session);
  const credentialPasses = running ? await require('./agent-http').activePasses(sessionId) : undefined;
  return {
    messages,
    ...(page ? { before: page.before, revision } : {}),
    running,
    stopping: require('./agent-task-control').stoppingTurn(session.conversationId),
    delegations,
    ...(handoffs.length ? { handoffs } : {}),
    plan,
    resumable:
      !running &&
      pending.length === 0 &&
      (!!session.continuation || stopped || planOpen),
    can_resume: resumeTurnReady(running, pending, stopped, hold, session, planOpen),
    can_resume_summary: resumeSummaryReady(running, pending, !!hold),
    summary_hold: hold,
    pending_approvals: pending,
    artifacts,
    questions,
    panels: panels || [],
    context: transcriptContext(session, context, credentialPasses),
    usage: usage || null,
    context_window: contextWindow,
    compaction_thresholds: require('./agent-compaction-threshold').effectiveThreshold(session),
    compacting: (projection.liveFor(session.conversationId).compactions || []).length > 0,
    ...(budget?.limit ? { token_budget: { limit: budget.limit, used: budget.used } } : {}),
  };
}

async function messagesPage(params) {
  const { before, around } = params;
  if (before === undefined && around === undefined) return messagesList(params, true);
  const cursor = before ?? around;
  if ((before !== undefined && around !== undefined) || !Number.isSafeInteger(cursor) || cursor < 1)
    throw validation('Indica un cursor válido');
  const session = await requireSession(params.session_id);
  const conv = await conversation(session.id);
  const page = around === undefined ? await projection.transcriptEntries(conv, before) : await projection.transcriptAround(conv, around);
  const { messages } = await projection.projectMessages(conv, session, page.entries, true);
  return { messages, before: page.before };
}

async function messagesSearch(params) {
  const query = typeof params.query === 'string' ? params.query.trim() : '';
  if (!query || query.length > 200) throw validation('La búsqueda admite de 1 a 200 caracteres');
  const session = await requireSession(params.session_id);
  return projection.searchTranscript(await conversation(session.id), query);
}

async function messageOrigin(params) {
  const { kind, ref } = params;
  if (!['artifact', 'task', 'decision'].includes(kind) || typeof ref !== 'string' || !ref || ref.length > 200)
    throw validation('Indica un origen de conversación válido');
  const session = await requireSession(params.session_id);
  return { id: await projection.transcriptOrigin(await conversation(session.id), kind, ref) };
}

async function roomsList(params) {
  return require('./agent-rooms').listRooms(String((params && params.session_id) || ''));
}

async function memoryShare(params) {
  const profiles = await _profiles();
  if (params.profile_ids.some((id) => !Object.hasOwn(profiles, id) || ['own', 'none'].includes(profiles[id].memory_scope))) {
    throw validation('Elige perfiles con acceso a memoria compartida');
  }
  return bridge('agent_internal_memory_share', params);
}

function sessionTitleFrom(content, mentionedBots) {
  return require('./agent-titles').shortTitle(content
    .replace(/@bot:([a-zA-Z0-9_-]+)/g, (token, id) => (mentionedBots.has(id) ? `@${mentionedBots.get(id).name}` : token))
  );
}

function planFromCall(call) {
  try {
    const normalized = planFromParams(JSON.parse(call.result).plan);
    if (normalized) return normalized;
  } catch {}
  return call.name === 'task_plan' ? planFromParams(call.params) : null;
}

function _latestPlan(messages, saved) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const calls = messages[i].tool_calls || [];
    for (let j = calls.length - 1; j >= 0; j -= 1) {
      const call = calls[j];
      if (!['task_plan', 'script_run'].includes(call.name) || call.status !== 'done') continue;
      const plan = planFromCall(call);
      if (plan) return plan;
    }
  }
  return planFromParams(saved);
}

async function latestPlan(sessionId) {
  const session = await requireSession(sessionId);
  const saved = await readPlan(sessionId);
  const { messages } = await projection.projectMessages(await conversation(sessionId), session);
  return _latestPlan(messages, saved);
}

function removalPath(requestedPath) {
  if (typeof requestedPath !== 'string' || !requestedPath.trim() || requestedPath.includes('\0')) {
    throw validation('Indica el archivo que quieres retirar');
  }
  return requestedPath;
}

async function contextRemoveFile(params) {
  const sessionId = String((params && params.session_id) || '');
  await requireSession(sessionId);
  const requestedPath = removalPath(params?.path);
  const { context } = await bridge('agent_internal_artifacts', { session_id: sessionId });
  const grant = context?.files?.find((file) => file.path === requestedPath);
  if (!grant) return { removed: 0 };
  const result = await bridge('agent_internal_grant_remove', { session_id: sessionId, path: grant.path });
  void require('./agent-file-watcher').syncWatchers().catch(() => console.warn('No se pudo sincronizar la vigilancia de archivos.'));
  return result;
}

async function workspaceSet(params) {
  const sessionId = String((params && params.session_id) || '');
  const session = await requireSession(sessionId);
  if (params.select === true) {
    if (projection.isRunning(session.conversationId))
      throw validation('Espera a que termine el turno para cambiar la carpeta de trabajo');
    const dialog = shared.dialog || require('electron').dialog;
    const win = shared.dialog ? undefined : require('./window-manager').getMainWindow();
    const response = await dialog.showOpenDialog(win || undefined, {
      title: 'Seleccionar carpeta de trabajo del agente',
      properties: ['openDirectory'],
    });
    if (!response || response.canceled || !response.filePaths?.length) {
      const { context } = await bridge('agent_internal_artifacts', { session_id: sessionId });
      return { workspace: context?.workspace || null };
    }
    if (projection.isRunning((await requireSession(sessionId)).conversationId))
      throw validation('Espera a que termine el turno para cambiar la carpeta de trabajo');
    const result = await bridge('agent_internal_grants_add', {
      session_id: sessionId,
      paths: [],
      folders: [response.filePaths[0]],
    });
    if (!result.workspace) throw validation(result.rejected?.[0]?.reason || 'No se pudo activar la carpeta de trabajo');
    void require('./agent-file-watcher').syncWatchers().catch(() => console.warn('No se pudo sincronizar la vigilancia de archivos.'));
    return { workspace: result.workspace };
  }
  const folder = typeof params.path === 'string' && params.path ? params.path : undefined;
  const result = await bridge('agent_internal_workspace_set', { session_id: sessionId, ...(folder ? { path: folder } : {}) });
  void require('./agent-file-watcher').syncWatchers().catch(() => console.warn('No se pudo sincronizar la vigilancia de archivos.'));
  return result;
}

function chatDelivery(params) {
  return require('./agent-attention').delivery(params);
}

function excelJsonHint(text) {
  const request = /(?:^|\s)(no\s+)?(?:(?:solo|sólo|únicamente|exclusivamente)\s+(?:un\s+)?json\b|json\s+puro\b)/i.exec(text);
  if (!request || request[1]) return '';
  const array = /\bjson\s+(?:como|en forma de)\s+(?:una?\s+)?(?:array|arreglo|lista)\b/i.test(text);
  const rows = /\bnúmeros? de filas?\b/i.test(text)
    ? 'Salvo indicación contraria, incluye para cada clave una lista de números de fila por cada lado. ' +
      'Usa [] si falta, una lista de un elemento si es única y todas las filas si hay duplicados, sin emparejarlas. '
    : '';
  return rows + 'La respuesta final completa debe pasar JSON.parse sin procesamiento previo. ' +
    `Entrega el ${array ? 'array' : 'objeto'} JSON sin Markdown, sin bloques de código, sin comillas invertidas y sin texto adicional. ` +
    (array ? 'El primer carácter debe ser [ y el último debe ser ].' : 'El primer carácter debe ser { y el último debe ser }.');
}

function excelReconciliationHint(text, granted, tools, fileSchema) {
  if (!/\b(?:concili|reconcil)\p{L}*/iu.test(text) ||
      !granted?.some((file) => path.extname(file).toLowerCase() === '.xlsx')) return '';
  const format = excelJsonHint(text);
  if (!tools.some((tool) => tool.name === 'file_read') || !fileSchema?.properties?.reconcile) return format;
  return 'Para conciliar los Excel adjuntos, usa primero file_read con reconcile si el pedido identifica las hojas y las columnas. ' +
    'Envía dos fuentes .xlsx en orden izquierda/derecha, por ejemplo {"path":"ruta absoluta","sheet":"Registro","key":"ID","value":"Importe"}. ' +
    'Usa encabezados exactos de la fila 1. Omite value en ambas fuentes si solo importa la clave. ' +
    'La herramienta usa los valores de fórmulas guardados en el archivo. complete=true acredita los conteos sobre ambas hojas. ' +
    'Si aparece next_offset, pásalo como detail_offset hasta leer todos los detalles: el resultado queda pendiente mientras falte una página. ' +
    'Usa la lectura habitual para descubrir columnas.' + (format ? '\n' + format : '');
}

async function requireChatInput(sessionId) {
  const session = await requireSession(sessionId);
  if (session.delegation?.handoff) throw validation('Responde a este encargo desde el chat de origen.');
  return session;
}

const normalizeMention = (value) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, '-');
const moduleAliases = new Set(
  Object.entries(require('../shared/agent-modules.json').modules)
    .flatMap(([id, spec]) => [id, spec.label, ...(spec.aliases || [])])
    .map(normalizeMention),
);

async function resolveBotMentions(content) {
  const mentionedBots = new Map();
  if (!content.includes('@')) return { mentionedBots, mentionText: content };
  const saved = Object.values(await _profiles());
  const mentionText = content.replace(
    /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|(?<![\p{L}\p{N}_@/])@(?:"([^"\r\n]+)"|bot:([a-zA-Z0-9_-]+)|([\p{L}\p{N}_-]+))/gu,
    (match, quoted, id, plain) => {
      if (match.startsWith('`')) return match;
      if (plain && moduleAliases.has(normalizeMention(plain))) return match;
      const found = saved.filter((profile) =>
        id ? profile.id === id : normalizeMention(profile.name) === normalizeMention(quoted || plain),
      );
      if (found.length > 1)
        throw validation(
          `@${quoted || plain} identifica varios bots; selecciónalo en las sugerencias de @ para usar su identificador`,
        );
      if (!found.length) {
        if (quoted || id) throw validation(`El bot mencionado ya no existe: ${quoted || id}`);
        return match;
      }
      mentionedBots.set(found[0].id, { id: found[0].id, name: found[0].name });
      return ' '.repeat(match.length);
    },
  );
  return { mentionedBots, mentionText };
}

function explicitBotCollaboration(bots, content, mentionText) {
  if (!bots.size) return false;
  if (/^(?:colabora|coordina|re[uú]ne|delega|asigna|encarga|p[ií]de(?:le)?)\b/iu.test(content)) return true;
  return content.startsWith('@') && !content.endsWith('?') &&
    /^\s+(?:verifica|revisa|redacta|analiza|investiga|comprueba|prepara)\s+\S/iu.test(mentionText);
}

function botMentionNote(bots, delegationTool, explicit, tools) {
  if (!bots.size) return '';
  const identities = JSON.stringify([...bots.values()]);
  if (!explicit) return require('./agent-handoff').PASSIVE_MENTION + identities;
  const roomNote = bots.size > 1 && delegationTool === 'agent_delegate' && tools.some(({ name }) => name === 'agent_room')
    ? 'Si pide que los bots conversen en una sala, abre sus delegaciones con agent_delegate en el mismo turno. ' +
      'Usa sus session_id en agent_room con turn_order=mentions y kickoff para etiquetar a quien deba empezar. '
    : '';
  return `El usuario solicita colaborar con estos bots guardados: ${identities}. ` +
    `Usa ${delegationTool} con su id exacto en agent y un encargo autocontenido. ${roomNote}` +
    'Reparte el trabajo, comparte las conclusiones verificadas con quien las necesite e integra los resultados. ' +
    'No confundas una mención con una ejecución: solo informa de colaboraciones que tengan un comprobante. ' +
    'Los bots delegados solo leen, no pueden delegar de nuevo ni acceden por sí solos a otros chats. ' +
    'No amplíes herramientas ni permisos por una mención.';
}

async function messageSend(params) {
  const sessionId = String((params && params.session_id) || '');
  const session = await requireChatInput(sessionId);
  const content = String(params.content || '')
    .trim()
    .slice(0, MAX_MESSAGE_CHARS);
  if (!content && (!Array.isArray(params.attachments) || !params.attachments.length))
    throw validation('El mensaje está vacío');
  const requestId =
    typeof params.request_id === 'string' && params.request_id
      ? params.request_id.slice(0, MAX_REQUEST_ID_CHARS)
      : undefined;
  if (requestId?.startsWith('panel-reply:')) throw validation('El identificador está reservado para respuestas de panel');
  const delivery = chatDelivery(params);
  return messageAdmission.sendOrReplay(
    session,
    requestId,
    () => sendNewMessage(session, content, requestId, params, delivery),
  );
}

async function panelReply({ session_id, panel_id, response }) {
  const session = await requireChatInput(session_id);
  const address = { session_id, panel_id };
  const requestId = `panel-reply:${panel_id}`;
  const { message } = await bridge('agent_internal_panel_prepare_delivery', { ...address, response });
  try {
    await messageAdmission.sendOrReplay(session, requestId, () =>
      sendNewMessage(session, message, requestId, {}, { correction: false, whenBusy: 'followUp' }),
    );
    return await bridge('agent_internal_panel_complete_delivery', address);
  } finally {
    projection.notifyChanged(session.conversationId);
  }
}

async function messageStatus(params) {
  const { session_id: sessionId, request_id: requestId } = params;
  if (typeof requestId !== 'string' || !requestId || requestId.length > MAX_REQUEST_ID_CHARS)
    throw validation('Indica un identificador de envío válido');
  return messageAdmission.readMessageStatus(await requireSession(sessionId), requestId);
}

async function prepareChatSubmission(session, content, requestId, params, { correction, whenBusy }) {
  const sessionId = session.id;
  await require('./agent-productivity').checkAdmission(session);
  resolvePortableProfile(shared.state.portableProfiles, session.conversationId);
  let artifactsRead = null;
  const readArtifacts = () => (artifactsRead ??= bridge('agent_internal_artifacts', { session_id: sessionId }));
  if (!(Array.isArray(params.attachments) && params.attachments.length)) readArtifacts().catch(() => {});
  const [{ approvals: pending }, budget] = await Promise.all([
    bridge('agent_internal_approvals_pending', { session_id: sessionId }),
    toolRegistry.sessionProfile(session).then((profile) => toolRegistry.profileBudget(profile)),
  ]);
  if (pending.length && whenBusy !== 'steer')
    throw validation('Resuelve primero las aprobaciones pendientes de esta conversación');
  if (budget && budget.exhausted) {
    throw validation(
      budget.usdExhausted
        ? 'Este agente agotó su presupuesto diario en USD; podrás seguir mañana o al ampliar su presupuesto'
        : 'Este agente agotó su presupuesto diario de tokens; podrás seguir mañana o al ampliar su presupuesto',
    );
  }
  await Promise.all([agentLoop.refreshTools(), providerRegistry.ensureProvider(session.provider, session.model)]);
  const [conv, { mentionedBots, mentionText }] = await Promise.all([
    conversation(sessionId), resolveBotMentions(content), _syncReasoning(session),
  ]);
  const initialAgent = await conv.agent(ctx());
  const configuredTools = initialAgent.tools;
  const explicitCollaboration = explicitBotCollaboration(mentionedBots, content, mentionText);
  const delegationTool = configuredTools.some((tool) => tool.name === 'agent_delegate')
    ? 'agent_delegate'
    : 'subagent_run';
  if (explicitCollaboration && !configuredTools.some((tool) => tool.name === delegationTool)) {
    throw validation(
      'Activa agent_delegate o subagent_run en Herramientas del agente para delegar en un bot; mencionar no habilita herramientas',
    );
  }
  await projection.observeTranscript(session);
  let skill = null;
  if (params.skill_id !== undefined) {
    if (projection.isRunning(session.conversationId))
      throw validation('Espera a que termine el turno en curso para invocar una skill');
    if (!(await conv.agent(ctx())).tools.some((tool) => tool.name === 'skills_read')) {
      throw validation(
        'Activa skills_read en Herramientas del agente para invocar una skill; elegir una skill no habilita herramientas',
      );
    }
    profileOptions.assertSkill(await toolRegistry.sessionProfile(session), params.skill_id);
    ({ skill } = await bridge('agent_internal_skill_resolve', {
      session_id: sessionId,
      skill_id: String(params.skill_id),
      profile_id: session.profile?.id || null,
    }));
  }
  const attached = _takeAttachments(params.attachments);
  const paths = attached.filter((a) => a.kind === 'files').map((a) => a.path);
  const folders = attached.filter((a) => a.kind === 'folder').map((a) => a.path);
  const { deliveryHint, localReadTool } = require('./agent-turn-input');
  const localRead = !skill && localReadTool(mentionText, paths.length > 0);
  const includeSkills = !skill && (!configuredTools.some((tool) => tool.name === 'skills_list') || !localRead);
  if (includeSkills) loadSkillCatalog(configuredTools);
  const files =
    paths.length || folders.length
      ? await bridge('agent_internal_grants_add', {
          session_id: sessionId,
          request_id: requestId || null,
          paths,
          folders,
        })
      : { granted: [], rejected: [] };
  const [mentions, { context: fileContext }] = await Promise.all([
    mentionText.includes('@')
      ? bridge('agent_internal_mentions', {
          text: mentionText,
          native_tools: [...shared.toolSpecs.values()].filter((t) => t.kind === 'native').map((t) => t.name),
        })
      : { modules: [], unknown: [], ambiguous: [] },
    readArtifacts(),
  ]);
  const mentionedTools = [
    ...toolRegistry.moduleToolNames(mentions.modules || []),
    ...(mentions.mcp_tools || []).filter((name) => shared.toolSpecs.has(name)),
  ];
  if (!mentionedTools.length && shared.state.automaticTools.has(sessionId)) {
    const model = shared.state.models.getModel(session.provider, session.model);
    mentionedTools.push(...await suggestedWebTools(mentionText, configuredTools, shared.toolSpecs, model));
  }
  if (mentionedTools.length) {
    const current = (await conv.agent(ctx())).tools.map((tool) => tool.name);
    const allows = await toolRegistry.profileToolFilter(session);
    const extra = mentionedTools.filter((name) => !current.includes(name) && (!allows || allows(name)));
    if (current.includes(toolRegistry.TOOLS_LOAD) && extra.length) {
      await conv.configure({ tools: [...current, ...extra].map((name) => ({ name })) }, ctx());
    }
  }
  const workspace = fileContext?.workspace || files.workspace;
  const designNote = require('./agent-design-tools').projectNote(fileContext?.design_project);
  const attachedNote = workspace
    ? `Espacio de trabajo activo: ${workspace}. ` +
      (localRead ? 'Usa rutas relativas dentro de esta carpeta. ' :
        'Esta es la carpeta de trabajo de la conversación, no un adjunto de solo lectura. ' +
        'Usa fs_* para leer, crear y editar archivos ahí; shell_run y shell_job_start sin cwd arrancan en esa carpeta. ') +
      'Conserva los modos de aprobación y verifica los resultados.'
    : 'Sin carpeta de trabajo activa: las rutas relativas se resuelven en los borradores de la conversación.';
  const agentConfig = mentionedTools.length || attached.length || skill || session.delegation
    ? await conv.agent(ctx()) : initialAgent;
  const skillIndex = includeSkills ? skillsIndex(session, agentConfig.tools, await toolRegistry.sessionProfile(session), mentionText) : null;
  const delegatedGuidance = session.delegation ? [SKILLS_GUIDE, ...legacyNotes(agentConfig.instructions)] : [];
  const botsNote = botMentionNote(mentionedBots, delegationTool, explicitCollaboration, configuredTools);
  const invokedSkillNote = skill
    ? `El usuario invocó la skill «${skill.name}» (skill_id ${skill.id}). Antes de cualquier otra herramienta llama a skills_read ` +
      'con ese skill_id y sigue next_offset hasta leer SKILL.md completo; después aplica sus instrucciones a este encargo. ' +
      skill.notice
    : '';
  const continuationNote = await continuationContext(session);
  const context = [
    continuationNote,
    mentions.context,
    designNote,
    attachedNote,
    deliveryHint(mentionText, agentConfig.tools, paths.some((file) => files.granted.includes(file))),
    excelReconciliationHint(mentionText, files.granted, agentConfig.tools, shared.toolSpecs.get('file_read')?.inputSchema),
    skillIndex?.note,
    ...delegatedGuidance,
    botsNote,
    invokedSkillNote,
    attached.length
      ? 'Archivos adjuntos por el usuario. Usa el path completo de cada adjunto. folder=true (carpeta) o false (archivo).\n' +
        `${shared.ATTACHMENTS_MARKER}\n${JSON.stringify(attached.map((item) => ({ path: item.path, folder: item.kind === 'folder' })))}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const images = await _inlineImages(
    agentConfig.model,
    attached,
    (files.rejected || []).map((item) => item.path),
  );
  const input =
    context || images.length
      ? [
          ...(content ? [{ type: 'text', text: content }] : []),
          ...images,
          ...(context ? [{ type: 'text', text: `${shared.CONTEXT_MARKER}\n${context}` }] : []),
        ]
      : content;
  return {
    conv, input, skill, skillIndex, files, mentions,
    title: sessionTitleFrom(content, mentionedBots),
    approvals: correction ? pending.map(({ id }) => id) : [],
  };
}

async function sendNewMessage(session, content, requestId, params, delivery) {
  const { whenBusy } = delivery;
  const correction = params.correction === true;
  const { conv, input, skill, skillIndex, files, mentions, title, approvals } =
    await prepareChatSubmission(session, content, requestId, params, delivery);
  if (!projection.isRunning(session.conversationId)) {
    shared.rounds.delete(session.conversationId);
    shared.turns.delete(session.conversationId);
    toolGating.requireSkill(session.conversationId, null);
  }
  if (skill && skill.warning) {
    await conv.submit(
      {
        type: 'write',
        ...(requestId ? { requestId: `${requestId}:skill` } : {}),
        entry: { kind: shared.NOTICE_KIND, data: { text: skill.warning } },
      },
      ctx(),
    );
  }
  const receipt = await messageAdmission.admitPreparedMessage(
    session,
    requestId,
    {
      content,
      title,
      correction,
      approvals,
      modules: (mentions.modules || []).map((id) => ({ id, label: mentions.labels?.[id] || id })),
      attachments: Array.isArray(params.attachments) ? params.attachments.slice(0, MAX_ATTACHMENTS).map(String) : [],
    },
    (admissionId) => require('./agent-attention').offer(session,
      { type: 'input', content: input, whenBusy, requestId: admissionId }, delivery.level,
      (draft) => submitChatInput(session, conv, draft, skill, skillIndex), approvals),
  );
  if (correction) shared.turns.get(session.conversationId)?.calls.clear();
  try {
    require('./agent-browser').resetUserActivity(session.id);
  } catch { console.warn('No se pudo reiniciar el control del navegador.'); }
  return {
    accepted: true,
    receipt,
    files,
    mentions: { modules: mentions.modules, unknown: mentions.unknown, ambiguous: mentions.ambiguous },
  };
}

async function submitChatInput(session, conv, draft, skill, skillIndex) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (skill) toolGating.requireSkill(session.conversationId, skill.id);
      const submission = await conv.submit(draft, ctx());
      if (skillIndex) shared.skillIndexes.set(session.conversationId, skillIndex.index);
      return submission;
    } catch (err) {
      if (skill) toolGating.requireSkill(session.conversationId, null);
      if (!(err && (err.name === 'ConversationBusy' || /busy/i.test(err.message || '')))) throw err;
      if (attempt === 1) throw validation('Ya hay un turno en curso en esta conversación');
      await Promise.race([conv.waitForIdle(ctx()), new Promise((r) => setTimeout(r, 5000))]);
    }
  }
}

async function fileInfo(params) {
  const sessionId = String(params.session_id || '');
  await requireSession(sessionId);
  const { resources } = params;
  if (!Array.isArray(resources) || !resources.length || resources.length > 20
    || !resources.every((resource) => typeof resource === 'string' && resource && resource.length <= 4096)) {
    throw validation('Indica entre 1 y 20 archivos');
  }
  return bridge('agent_internal_file_info', { session_id: sessionId, resources });
}

async function filePreview(params) {
  const sessionId = String(params.session_id || '');
  await requireSession(sessionId);
  const { resource, attachment_id: attachmentId, page = 0, sheet = 0 } = params;
  const hasResource = typeof resource === 'string' && !!resource;
  const hasAttachment = typeof attachmentId === 'string' && !!attachmentId;
  if (
    ![page, sheet].every((value) => Number.isSafeInteger(value) && value >= 0) ||
    hasResource === hasAttachment ||
    (resource !== undefined && !hasResource) ||
    (attachmentId !== undefined && !hasAttachment)
  ) {
    throw validation('Indica un archivo y una página u hoja válidos');
  }
  if (hasAttachment) {
    const [item] = _takeAttachments([attachmentId]);
    if (item.kind === 'folder') throw validation('Selecciona un archivo para previsualizar');
    return bridge('agent_internal_file_preview', { session_id: sessionId, selected_file: item.path, page, sheet });
  }
  return bridge('agent_internal_file_preview', { session_id: sessionId, resource, page, sheet });
}

async function attach(params) {
  const kind = params && params.kind === 'folder' ? 'folder' : 'files';
  let filePaths;
  let picked = false;
  if (Array.isArray(params?.resources)) {
    filePaths = await _sessionResourcePaths(params);
  } else if (Array.isArray(params?.paths) || Array.isArray(params?.data)) {
    filePaths = [...(await _droppedPaths(params.paths)), ...(await _pastedFiles(params.data))];
  } else {
    const dialog = shared.dialog || require('electron').dialog;
    const win = shared.dialog ? undefined : require('./window-manager').getMainWindow();
    const response = await dialog.showOpenDialog(win || undefined, {
      title: kind === 'folder' ? 'Adjuntar carpeta para el agente' : 'Adjuntar archivos para el agente',
      properties: kind === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
    });
    if (!response || response.canceled || !Array.isArray(response.filePaths)) return { attachments: [] };
    filePaths = response.filePaths;
    picked = true;
  }
  const now = Date.now();
  for (const [id, item] of shared.attachments) {
    if (now - item.created > ATTACHMENT_TTL_MS) shared.attachments.delete(id);
  }
  const attachments = filePaths.slice(0, MAX_ATTACHMENTS).map((filePath) => {
    const id = crypto.randomBytes(9).toString('hex');
    shared.attachments.set(id, { path: filePath, kind, created: now, picked });
    return { id, name: path.basename(filePath), kind };
  });
  return { attachments };
}

async function _sessionResourcePaths(params) {
  const sessionId = String(params.session_id || '');
  await requireSession(sessionId);
  const filePaths = [];
  for (const resource of params.resources.slice(0, MAX_ATTACHMENTS))
    filePaths.push(await _resolveResource(sessionId, resource));
  return filePaths;
}

async function _resolveResource(sessionId, resource) {
  if (typeof resource !== 'string' || !resource || resource.length > 4096) throw validation('Archivo no válido');
  return (await bridge('agent_internal_file_resolve', { session_id: sessionId, resource })).path;
}

async function fileOpenHtml(params) {
  const sessionId = String(params.session_id || '');
  await requireSession(sessionId);
  const source = await _resolveResource(sessionId, params.resource);
  if (!/^\.html?$/i.test(path.extname(source))) throw validation('Selecciona un archivo HTML');
  await (shared.browser || require('./agent-browser')).openHtml(source, sessionId);
  return { opened: true };
}

async function fileSave(params) {
  const sessionId = String(params.session_id || '');
  await requireSession(sessionId);
  const source = await _resolveResource(sessionId, params.resource);
  const dialog = shared.dialog || require('electron').dialog;
  const win = shared.dialog ? undefined : require('./window-manager').getMainWindow();
  const extension = path.extname(source).slice(1);
  const choice = await dialog.showSaveDialog(win || undefined, {
    title: 'Descargar archivo',
    defaultPath: path.basename(source),
    ...(extension ? { filters: [{ name: extension.toUpperCase(), extensions: [extension] }] } : {}),
  });
  if (!choice || choice.canceled || !choice.filePath) return { cancelled: true };
  if (path.resolve(choice.filePath) !== path.resolve(source)) await fs.promises.copyFile(source, choice.filePath);
  return { saved: true, name: path.basename(choice.filePath) };
}

async function _droppedPaths(paths) {
  const out = [];
  for (const raw of Array.isArray(paths) ? paths.slice(0, MAX_ATTACHMENTS) : []) {
    if (typeof raw !== 'string' || !path.isAbsolute(raw)) throw validation('Ruta de adjunto no válida');
    try {
      out.push(require('./path-allowlist').assertAllowedReadPath(raw));
    } catch {
      throw validation(`Adjunto no autorizado: ${path.basename(raw)}`);
    }
  }
  return out;
}

async function _pastedFiles(data) {
  const items = Array.isArray(data) ? data.slice(0, MAX_ATTACHMENTS) : [];
  if (!items.length) return [];
  const dir = path.join(_agentDir(), 'attachments');
  await fs.promises.mkdir(dir, { recursive: true });
  const out = [];
  for (const item of items) {
    const bytes = Buffer.from(typeof item?.data === 'string' ? item.data : '', 'base64');
    if (!bytes.length || bytes.length > MAX_PASTED_BYTES)
      throw validation('El archivo pegado está vacío o supera 20 MB');
    const name =
      path
        .basename(String(item.name || ''))
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .slice(0, 80) || 'pegado';
    const target = path.join(dir, `${crypto.randomBytes(6).toString('hex')}-${name}`);
    await fs.promises.writeFile(target, bytes);
    out.push(target);
  }
  return out;
}

async function _inlineImages(ref, attached, rejected) {
  const candidates = attached.filter(
    (a) => a.kind === 'files' && !rejected.includes(a.path) && IMAGE_MIME[path.extname(a.path).toLowerCase()],
  );
  if (!candidates.length) return [];
  const model = ref && shared.state.models.getModel(ref.provider, ref.modelId);
  if (!model || !model.input.includes('image')) return [];
  const { mapWithConcurrency } = require('./autoimg-concurrency');
  const images = await mapWithConcurrency(candidates, 3, async (item) => {
    const stat = await fs.promises.stat(item.path);
    if (!stat.isFile() || stat.size > MAX_INLINE_IMAGE_BYTES) return null;
    return {
      type: 'image',
      data: (await fs.promises.readFile(item.path)).toString('base64'),
      mimeType: IMAGE_MIME[path.extname(item.path).toLowerCase()],
    };
  });
  return images.filter(Boolean);
}

function _takeAttachments(ids) {
  if (!Array.isArray(ids)) return [];
  const taken = [];
  for (const id of ids.slice(0, MAX_ATTACHMENTS)) {
    const item = shared.attachments.get(String(id));
    if (!item || Date.now() - item.created > ATTACHMENT_TTL_MS) {
      throw validation('Un adjunto ya no está disponible; vuelve a adjuntarlo');
    }
    taken.push(item);
  }
  return taken;
}

function _accounts() {
  const accounts = {};
  const connections = require('./connections-session');
  for (const provider of ['google', 'microsoft']) {
    const account = connections.loadTokens(provider)?.account;
    if (account) accounts[provider] = String(account);
  }
  const email = require('./autoimg-user-scope').getActiveEmail();
  if (email) accounts.autoimg = String(email);
  return accounts;
}

let toolVersions = new Map();

function currentToolVersions() {
  const next = new Map();
  const tools = [];
  for (const { name, description, inputSchema, gated } of shared.toolSpecs.values()) {
    const shape = JSON.stringify({ description: description || '', inputSchema: inputSchema || null, gated: !!gated });
    const cached = toolVersions.get(name);
    const version = cached?.shape === shape ? cached.version : crypto.hash('sha256', shape).slice(0, 16);
    next.set(name, { shape, version });
    tools.push({ name, version });
  }
  toolVersions = next;
  return tools;
}

let skillCatalogIndex = [];
let skillCatalogLoad = null;

function loadSkillCatalog(tools) {
  if (skillCatalogLoad || !tools.some((tool) => tool.name === 'skills_read')) return;
  const load = bridge('agent_skills_list', { include_starters: true })
    .then(({ skills = [] }) => {
      if (skillCatalogLoad !== load) return;
      skillCatalogIndex = skills.filter((skill) => skill.review_status !== 'pending');
    })
    .catch(() => console.warn('No se pudo actualizar el índice de habilidades.'))
    .finally(() => {
      if (skillCatalogLoad === load) skillCatalogLoad = null;
    });
  skillCatalogLoad = load;
}

function skillsIndex(session, tools, profile, text) {
  if (!tools.some((tool) => tool.name === 'skills_read')) return null;
  const words = text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').match(/[a-z]+/g) || [];
  const index = skillCatalogIndex
    .filter((skill) => skill.provenance !== 'starter' ||
      skill.triggers?.every((group) => group.some((prefix) => words.some((word) => word.startsWith(prefix)))))
    .filter((skill) => !profile?.skill_ids || profile.skill_ids.includes(skill.id))
    .slice(0, MAX_INDEXED_SKILLS)
    .map((skill) => `- ${skill.name} (skill_id ${skill.id}): ${String(skill.description || '').slice(0, 160)}`)
    .join('\n');
  if (!index || shared.skillIndexes.get(session.conversationId) === index) return null;
  return {
    index,
    note:
      'Skills disponibles. Usa skills_read para la especialidad requerida. skills_list incluye también carpetas adjuntas y perfil.\n' +
      index,
  };
}

function memoryDependencies(session, profile) {
  if (session.incognito === true || effectiveScope(session, profile) === 'none') return { tools: [], accounts: {} };
  const tools = currentToolVersions();
  const read = tools.find((tool) => tool.name === 'skills_read');
  if (read && toolRegistry.profileFilter(profile)?.(read.name) === false) read.available = false;
  return { tools, accounts: _accounts() };
}

function memoryScope(session, profile) {
  return {
    profile_id: session.profile?.id,
    memory_scope: effectiveScope(session, profile),
    ...(session.memory_mode && { session_mode: session.memory_mode }),
    incognito: session.incognito === true,
    private_memory: !session.delegation,
  };
}

function memoryContext(session, text, profile, workSessions, feedback) {
  return bridge('agent_internal_memory_context', {
    session_id: session.id,
    text,
    ...memoryDependencies(session, profile),
    ...memoryScope(session, profile),
    work_session_ids: workSessions,
    ...(feedback && { feedback }),
  });
}

async function _promoteCandidates(session, summary) {
  if (session.incognito === true || session.delegation) return;
  if (blocksLearning(session)) return;
  await promoteCitedCandidates(session, summary);
}

async function promoteCitedCandidates(session, summary) {
  try {
    const items = await require('./agent-memory-jobs').citedCompactionItems(session, compactionPolicy.memoryCandidates(summary));
    if (!items.length) return;
    const counts = await bridge('agent_internal_memory_promote', { session_id: session.id, items });
    require('./app-log').logInfo(
      `[agent] memoria candidata de ${session.id}: ${counts.promoted} promovidos, ${counts.updated} renovados, ` +
        `${counts.deduplicated} deduplicados, ${counts.rejected} descartados`,
    );
  } catch (err) {
    console.error(`[agent] no se pudo promover la memoria candidata: ${providerRegistry.sanitizeProviderError(err.message)}`);
  }
}

const memoryRefreshes = new Map();

function regenerateMemorySnapshot(sessionId) {
  if (memoryRefreshes.has(sessionId)) return memoryRefreshes.get(sessionId);
  const refresh = _refreshCommittedMemory(sessionId)
    .catch((err) =>
      console.error(`[agent] no se pudo actualizar la memoria: ${providerRegistry.sanitizeProviderError(err.message)}`),
    )
    .finally(() => memoryRefreshes.delete(sessionId));
  memoryRefreshes.set(sessionId, refresh);
  return refresh;
}

function committedSummary(head) {
  const content = head.model?.[0]?.content;
  return compactionPolicy.unwrapCompactionSummary(typeof content === 'string' ? content : content?.[0]?.text);
}

async function _refreshCommittedMemory(sessionId) {
  const { harness, SessionsDoc } = shared.state;
  const { pi } = shared.deps;
  let refreshed = false;
  let attempted;
  for (;;) {
    const candidate = await harness.commit(async (tx) => {
      const session = (await tx.doc(SessionsDoc)).sessions[sessionId];
      if (!session || session.deleted) return undefined;
      const head = await tx.latestHeadMarker(session.conversationId);
      if (head?.kind !== pi.CompactionEntry.kind || head.id === session.memory_checkpoint) return undefined;
      return { session: { ...session, profile: session.profile ? { ...session.profile } : session.profile }, head };
    }, ctx());
    if (!candidate || candidate.head.id === attempted) return refreshed;
    const { session, head } = candidate;
    attempted = head.id;
    const summary = committedSummary(head);
    if (!summary) return refreshed;
    const record = await require('./agent-compaction-record').committed(session, head, summary);
    if (!(await _markMemoryCheckpoint(session, head, summary, record))) continue;
    refreshed = true;
    shared.skillIndexes.delete(session.conversationId);
    compactionPolicy.recordCommittedCompaction(session, head, summary, record?.metrics);
    if (record) {
      shared.state.pendingCompactionMetrics.delete(session.id);
      projection.notifyChanged(session.conversationId);
    }
  }
}

async function _markMemoryCheckpoint(session, head, summary, record) {
  const { harness, SessionsDoc } = shared.state;
  const profile = await toolRegistry.sessionProfile(session);
  if (profile?.memory_scope !== 'none' && !session.incognito && !session.delegation)
    await _promoteCandidates(session, summary);
  return harness.commit(async (tx) => {
    const current = (await tx.doc(SessionsDoc)).sessions[session.id];
    if (!current || current.deleted || (await tx.latestHeadMarker(session.conversationId))?.id !== head.id)
      return false;
    current.memory_checkpoint = head.id;
    if (record) {
      current.compaction_metrics ??= {};
      current.compaction_metrics[head.id] = record.metrics;
      current.compaction_preferences = record.refs;
    }
    return true;
  }, ctx());
}

async function toolsList(params = {}) {
  let enabled;
  let tools;
  let session = null;
  if (params.session_id) {
    await agentLoop.refreshTools();
    const conv = await conversation(String(params.session_id));
    session = (await sessions())[String(params.session_id)] || null;
    enabled = new Set((await conv.agent(ctx())).tools.map((tool) => tool.name));
    tools = [...shared.toolSpecs.values()];
  } else {
    tools = await toolRegistry.allToolSpecs();
  }
  loadSkillCatalog(tools);
  tools = tools.filter((tool) => !['agent_wake_parent', 'agent_progress_note'].includes(tool.name) || !!session?.delegation);
  return {
    tools: tools.map((t) => ({
      name: t.name,
      gated: !!t.gated,
      kind: ['mcp', 'native'].includes(t.kind) ? t.kind : 'backend',
      module: t.module || null,
      ...(Array.isArray(t.providers) ? { providers: t.providers } : {}),
      ...(typeof t.mcp_server_id === 'string' ? { mcp_server_id: t.mcp_server_id } : {}),
      ...(enabled ? { enabled: enabled.has(t.name) } : {}),
      ...(session && t.name !== require('./agent-mcp-proxy').MCP_CALL
        ? { permission: resolvePermission(t, session, shared.globalRules) }
        : {}),
    })),
  };
}

function rememberToolMode(session, names) {
  if (names === null && !session.profile) shared.state.automaticTools.add(session.id);
  else shared.state.automaticTools.delete(session.id);
}

async function toolsSet(params) {
  const conv = await conversation(String((params && params.session_id) || ''));
  const names = params.names;
  if (names !== null && (!Array.isArray(names) || names.some((name) => typeof name !== 'string'))) {
    throw validation('Selecciona una lista de herramientas o restablece la selección');
  }
  const available = new Set((await toolRegistry.allToolSpecs()).map((tool) => tool.name));
  if (names && names.some((name) => !available.has(name)))
    throw validation('La selección contiene herramientas no disponibles');
  const session = await requireSession(String(params.session_id || ''));
  const allows = await toolRegistry.profileToolFilter(session);
  if (allows && names && names.some((name) => !allows(name))) {
    throw validation('El agente guardado de esta conversación no permite alguna de esas herramientas');
  }
  await agentLoop.refreshTools();
  const selected =
    names !== null
      ? [...new Set(names)]
      : await initialToolsForModel(
        await toolRegistry.sessionProfile(session), [...shared.toolSpecs.values()],
        shared.state.models.getModel(session.provider, session.model),
      );
  await conv.configure({ tools: agentWork.toolSelection(selected, names === null && !session.profile) }, ctx());
  rememberToolMode(session, names);
  return toolsList(params);
}

async function turnStatus(params) {
  const sessionId = String((params && params.session_id) || '');
  const session = await requireSession(sessionId);
  await projection.observeTranscript(session);
  const pending = await require('./agent-tool-approval').pendingUserApprovals(sessionId);
  return {
    running: projection.isRunning(session.conversationId),
    pending_approvals: pending,
    last_error: session.last_error || null,
    compacting: (projection.liveFor(session.conversationId).compactions || []).length > 0,
  };
}

async function turnCancel(params) {
  const sessionId = String((params && params.session_id) || '');
  const session = await requireSession(sessionId);
  return require('./agent-task-control').stopTurn(session, params.mode, finishTurnCancellation);
}

async function finishTurnCancellation(session, stop) {
  const sessionId = session.id;
  await projection.observeTranscript(session);
  const live = projection.liveFor(session.conversationId);
  const pending = (await bridge('agent_internal_approvals_pending', { session_id: sessionId })).approvals;
  const busy = live.run || live.inbox?.length;
  const { cancellationOutcome } = require('./agent-turn-outcome');
  const outcome = cancellationOutcome(live, shared.turns.get(session.conversationId));
  const handover = require('./agent-browser').handoverPending(sessionId);
  const conv = await conversation(sessionId);
  const control = require('./agent-task-control');
  await control.waitForStep(stop, live, pending, conv);
  const summary = control.stoppedSummary(shared.turns.get(session.conversationId), stop.mode);
  const [children] = await Promise.all([
    require('./agent-tasks')
      .cancelDelegations(sessionId)
      .then(async (count) => {
        await conv.abort(ctx());
        return count;
      }),
    conv.abort(ctx()),
  ]);
  if (!busy && pending.length === 0 && !children) return { cancelled: false };
  if (pending.length) await bridge('agent_internal_approvals_deny_session', { session_id: sessionId });
  await control.confirmStop(stop);
  await conv
    .submit(
      {
        type: 'write',
        entry: {
          kind: NOTICE_KIND,
          data: {
            text: [CANCELLED_NOTE, summary, handover && 'El paso manual del navegador quedó pendiente de verificación.'].filter(Boolean).join(' '),
            ...outcome,
            summary,
          },
        },
      },
      ctx(),
    )
    .catch((cause) => {
      throw new Error('Se detuvo el turno pero no se pudo registrar la cancelación en el chat.', { cause });
    });
  await conv.waitForIdle(ctx());
  return { cancelled: true, stopping: false, mode: stop.mode, summary };
}

function scopedRuleForApproval(approval) {
  const engine = require('./agent-policy-engine');
  const method = String((approval && approval.method) || '');
  const params = (approval && approval.params) || {};
  let candidate = null;
  if (method === 'shell_run' || method === 'shell_job_start') {
    const command = typeof params.command === 'string' ? params.command.trim() : '';
    const singleSegment = command && !/&&|\|\||[;|]/.test(command);
    if (singleSegment) candidate = { scope: 'command', value: command, decision: 'allow' };
  } else if (typeof params.path === 'string' && params.path.trim() && /^(fs_|spreadsheet_)/.test(method)) {
    const trimmed = params.path.trim().replace(/[\\/]+$/, '');
    const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    candidate = { scope: 'path', value: cut > 0 ? trimmed.slice(0, cut) : trimmed, decision: 'allow' };
  } else if (/^mcp2?__/.test(method)) {
    const context = (approval && approval.context) || {};
    const server = typeof context.server_name === 'string' && context.server_name.trim()
      ? context.server_name.trim() : null;
    const toolName = typeof context.tool === 'string' && context.tool.trim() ? context.tool.trim() : null;
    if (server && toolName) candidate = { scope: 'mcp', value: `${server}/${toolName}`, decision: 'allow' };
    else if (server) candidate = { scope: 'mcp', value: server, decision: 'allow' };
  }
  if (!candidate) {
    if (/^(shell_run$|shell_job_start$|fs_|spreadsheet_|mcp2?__)/.test(method)) {
      throw validation('No se puede determinar el alcance del permiso. Aprueba solo esta acción.');
    }
    return null;
  }
  return engine.validateScopedRules([candidate])[0];
}

async function addSessionScopedRule(sessionId, rule) {
  const engine = require('./agent-policy-engine');
  return shared.state.harness.commit(async (tx) => {
    const doc = await tx.doc(shared.state.SessionsDoc);
    const current = doc.sessions[sessionId];
    if (!current || current.deleted) throw notFound('Conversación no encontrada.');
    const existing = Array.isArray(current.scoped_rules) ? current.scoped_rules : [];
    const key = `${rule.scope}:${engine.normalizeScopeValue(rule.scope, rule.value)}`;
    if (existing.some((item) => `${item.scope}:${item.value}` === key && item.decision === rule.decision)) return true;
    const merged = [...existing.filter((item) => `${item.scope}:${item.value}` !== key), rule].slice(-engine.MAX_SCOPED_RULES);
    current.scoped_rules = engine.validateScopedRules(merged);
    current.updated_at = Date.now();
    return true;
  }, ctx());
}

async function rememberApproval(approval, scopedRule) {
  const method = String(approval.method || '');
  if (method.startsWith('web_')) {
    const policy = require('./agent-browser-policy');
    const domain = policy.hostOf(approval.context && approval.context.page_url);
    if (!domain) throw validation('No se pudo determinar el dominio.');
    if (!policy.isBlocked(domain)) policy.addAlwaysAllowed(domain);
  } else if (!method.startsWith('cua_') && approval.channel) {
    if (scopedRule) await addSessionScopedRule(String(approval.session_id), scopedRule);
    else await saveSessionRule(String(approval.session_id), String(approval.channel), 'allow');
  }
}

function approvalDecision(params, approvalId, approved, remember) {
  return {
    approval_id: approvalId,
    approve: !!approved && !params.excludeFirst,
    source: 'manual',
    ...(!approved && params.reason ? { reason: require('./turn-log').redactText(params.reason) } : {}),
    ...(approved && params.selected ? { selected: params.selected } : {}),
    ...(approved && params.revision ? { revision: params.revision } : {}),
    ...(approved && params.temporary ? { temporary: true } : {}),
    ...(params.grant_app ? { grant_app: true } : {}),
    ...(remember ? { remember: true } : {}),
  };
}

async function approve(params, approved) {
  const approvalId = String((params && params.approval_id) || '');
  if (approved && params.temporary && shared.approvalReviews.has(approvalId))
    throw validation('El revisor solicita una confirmación individual.');
  const channel = typeof params.channel === 'string' ? params.channel : '';
  const rule = params.rule === 'allow' || params.rule === 'deny' ? params.rule : null;
  if ((channel && !rule) || (rule && !channel)) throw validation('Indica el canal y la regla juntos');
  const remember = approved && params.remember === true;
  let scopedRule;
  if (rule || remember) {
    if (rule && rule !== (approved ? 'allow' : 'deny')) throw validation('La regla no coincide con la decisión');
    const { approval: current } = await bridge('agent_internal_approval_status', { approval_id: approvalId });
    if (!current || current.status !== 'pending') {
      throw validation(
        current && current.status === 'expired'
          ? 'La aprobación expiró; vuelve a pedírselo al agente'
          : 'La aprobación ya no está pendiente',
      );
    }
    if (remember) scopedRule = scopedRuleForApproval(current);
    if (rule) {
      if (channel !== current.channel) throw validation('La regla no corresponde a la solicitud');
      validateRules({ [channel]: rule });
    }
  }
  const decision = approvalDecision(params, approvalId, approved, remember);
  const { approval } = await bridge('agent_internal_approval_decide', decision);
  let persistenceError;
  if (rule) {
    try {
      await saveSessionRule(String(approval.session_id), channel, rule);
    } catch {
      persistenceError = new Error('Se aplicó la decisión, pero no se pudo guardar la regla del canal.');
    }
  }
  if (remember && approval?.status === 'approved') {
    try {
      await rememberApproval(approval, scopedRule);
    } catch {
      persistenceError = new Error('La acción se aprobó, pero no se pudo guardar el permiso para futuras acciones.');
    }
  }
  toolGating.notifyDecision(approvalId);
  const approvalCall = approval && toolGating.callKey(String(approval.session_id), String(approval.call_id));
  const approvalSession = approval && (await sessions())[String(approval.session_id)];
  const approvalLive = approvalSession && shared.live.get(approvalSession.conversationId);
  const liveWait =
    approval &&
    (shared.liveApprovals.has(approval.id) ||
      shared.approvalsByCall.has(approvalCall) ||
      ((approvalLive && approvalLive.tools) || []).some(
        (t) => t.callId === providerCallId(approval.call_id) && t.status !== 'done',
      ));
  if (approval && !liveWait) {
    await new Promise((r) => setTimeout(r, 150));
    const stillLive = shared.liveApprovals.has(approval.id) || shared.approvalsByCall.has(approvalCall);
    if (!stillLive) await _settleRecoveredApproval(approval);
  }
  if (persistenceError) throw persistenceError;
  return { approval };
}

async function effectUndo(params) {
  const sessionId = _text(params.session_id, 'la conversación', 120, true);
  const callId = _text(params.call_id, 'la acción', 200, true);
  await requireSession(sessionId);
  const result = await bridge('agent_internal_effect_undo', { session_id: sessionId, call_id: callId });
  try {
    const conv = await conversation(sessionId);
    const name = path.basename(String((result && result.path) || '')) || 'el archivo';
    await conv.submit(
      {
        type: 'write',
        requestId: `undo:${callId}`,
        entry: {
          kind: NOTICE_KIND,
          data: {
            text:
              `El usuario deshizo la acción sobre «${name}». ` +
              'No asumas que el archivo conserva el contenido escrito: vuelve a leerlo antes de usarlo o de repetir la acción.',
          },
        },
      },
      ctx(),
    );
  } catch (cause) {
    throw new Error('Se deshizo la acción, pero no se pudo avisar al agente. No repitas la operación.', { cause });
  }
  return result;
}

async function _settleRecoveredApproval(approval) {
  const sessionId = String(approval.session_id || '');
  const session = (await sessions())[sessionId];
  if (!session || session.deleted) return;
  const conv = await shared.state.harness.conversation(session.conversationId, ctx());
  if (!conv) return;
  const callId = providerCallId(approval.call_id);
  const method = String(approval.method || '');

  if (await recoveredApprovalSettled(conv, approval, callId)) return;

  let text;
  let isError = false;
  let diagnostics;
  if (approval.status === 'approved') {
    try {
      text = await toolDispatch.dispatchApproved(approval, ctx());
      try {
        isError = !!JSON.parse(text).error;
      } catch {}
    } finally {
      try {
        require('./agent-browser').release(sessionId);
      } catch { console.warn('No se pudo liberar el navegador tras la aprobación.'); }
    }
  } else {
    text = JSON.stringify({ error: require('./agent-tool-approval').rejected(approval) });
    isError = true;
    diagnostics = [{ severity: 'info', message: 'denied', code: 'blocked' }];
  }
  await conv.submit(
    {
      type: 'write',
      entry: {
        kind: 'pi.tool-result',
        model: [
          {
            role: 'toolResult',
            toolCallId: callId,
            toolName: method,
            content: [{ type: 'text', text }],
            isError,
            timestamp: Date.now(),
          },
        ],
        ...(diagnostics ? { data: { diagnostics } } : {}),
      },
    },
    ctx(),
  );
}

async function recoveredApprovalSettled(conv, approval, callId) {
  if (await _resultEntryFor(conv, callId)) return true;
  const taskId = Number(dispatchTaskId(approval.call_id));
  return approval.status === 'approved' && taskId && (await shared.state.harness.getTask(taskId, ctx()))?.abortRequested;
}

function tasksList(params) {
  return require('./agent-tasks').listTasks(params || {});
}

function tasksSave(params) {
  return require('./agent-tasks').saveTask(params || {});
}

function taskAction(params, method, accept) {
  if (params?.idea === true) return require('./agent-proactive-runner').resolveIdea(params.id, accept);
  return require('./agent-tasks')[method](params || {});
}

function tasksCancel(params) {
  return taskAction(params, 'cancelTask', false);
}

function tasksRun(params) {
  return taskAction(params, 'runTaskNow', true);
}

function tasksQueue(params) {
  return require('./agent-tasks').queueControl(params || {});
}

function tasksRespond(params) {
  return require('./agent-tasks').respondToTask(params || {});
}

function tasksVerify(params) {
  return require('./agent-tasks').verifyTask(params || {});
}

async function _resultEntryFor(conv, callId) {
  const entries = await projection.allEntries(conv);
  const owner = entries.findLastIndex(
    (entry) =>
      entry.kind === 'pi.assistant' &&
      entry.model &&
      entry.model[0] &&
      (entry.model[0].content || []).some((block) => block && block.type === 'toolCall' && block.id === callId),
  );
  return entries
    .slice(owner + 1)
    .some(
      (entry) =>
        entry.kind === 'pi.tool-result' && entry.model && entry.model[0] && entry.model[0].toolCallId === callId,
    );
}

function timeCall(op, fn) {
  return (...args) => {
    const started = performance.now();
    return Promise.resolve(fn(...args)).finally(() => noteDbOp(op, performance.now() - started));
  };
}

function timeConversation(conv) {
  if (!conv || conv.submit.__timed) return conv;
  const submit = conv.submit.bind(conv);
  const compact = conv.compact.bind(conv);
  conv.submit = timeCall('submit', (draft, context) => draft.type === 'input'
    ? projection.withWatcher(conv.id, () => submit(draft, context))
    : submit(draft, context));
  conv.submit.__timed = true;
  conv.compact = (...args) => projection.withWatcher(conv.id, () => compact(...args));
  return conv;
}

function instrumentHarness(harness) {
  harness.commit = timeCall('commit', harness.commit.bind(harness));
  const conversation = harness.conversation.bind(harness);
  harness.conversation = async (...args) => timeConversation(await conversation(...args));
  const createConversation = harness.createConversation.bind(harness);
  harness.createConversation = async (...args) => timeConversation(await createConversation(...args));
  return harness;
}

async function shutdown() {
  shared.state?.decisions?.dispose();
  shared.state?.stopIdleWrites?.();
  await shared.state?.chatLearning;
  await shared.state?.skillWrites;
  shared.state?.keepAwake?.dispose();
  compactionPolicy.flushAuditSync();
  await compactionPolicy.flushAudit();
  await require('./agent-tasks').stop();
  for (const stream of shared.watchers.values()) {
    try {
      await stream.stop();
    } catch { console.warn('No se pudo detener el flujo del agente.'); }
  }
  shared.watchers.clear();
  shared.live.clear();
  toolVersions.clear();
  skillCatalogIndex = [];
  skillCatalogLoad = null;
  require('./agent-browser').close();
  require('./agent-cua').close();
  if (shared.state) {
    const harness = shared.state.harness;
    shared.state = null;
    try {
      await harness.close(ctx());
    } catch { console.warn('No se pudo cerrar el almacén de conversaciones.'); }
  }
  await require('./session-search').closeSearchIndex();
  await flushDbOps();
}

module.exports = {
  memoryContext,
  sessionTitleFrom,
  regenerateMemorySnapshot,
  latestPlan,
  activitySnapshot: async () => {
    if (!shared.state) return [];
    const { attention = {} } = await bridge('agent_internal_activity', {});
    const waitsDoc = await shared.state.harness.snapshot(shared.state.WaitsDoc, ctx());
    const activeWaits = new Set(
      Object.values((waitsDoc && waitsDoc.waits) || {})
        .filter(
          (wait) =>
            wait.status === 'waiting' && (wait.active_boot || wait.boot) === shared.boot && wait.deadline > Date.now(),
        )
        .map((wait) => wait.session_id),
    );
    return Object.values(await sessions())
      .filter((session) => !session.deleted)
      .map((session) => ({
        id: session.id,
        title: session.title || 'Conversación',
        status:
          attention[session.id] ||
          (shared.waitingInput.has(session.id)
            ? 'waiting_input'
            : [...shared.approvalsByCall].some(
                  ([key, id]) => key.startsWith(`${session.id}:`) && shared.liveApprovals.has(id),
                )
              ? 'waiting_approval'
              : activeWaits.has(session.id)
                ? 'waiting_event'
                : projection.isRunning(session.conversationId)
                  ? 'running'
                  : session.continuation
                    ? 'waiting_input'
                    : session.last_error
                      ? 'failed'
                      : 'completed'),
      }));
  },
  open: _open,
  shutdown,
  handlers: {
    agent_sessions_list: sessionsList,
    agent_session_create: sessionCreate,
    agent_edit_preview: require('./agent-branches').editPreview,
    agent_side_chat: require('./agent-branches').sideChat,
    agent_session_fork: async (params) => {
      const session = await require('./agent-branches').fork(params);
      await refreshSessionAutonomy(session);
      return { session: toPublicSession(session) };
    },
    agent_session_delete: sessionDelete,
    agent_session_rename: sessionRename,
    agent_session_model_set: sessionModelSet,
    agent_session_incognito_set: sessionIncognitoSet,
    agent_session_permissions_set: sessionPermissionsSet,
    agent_session_rules_set: sessionRulesSet,
    agent_policy_get: policyState,
    agent_policy_rules_set: policyRulesSet,
    agent_settings_get: settingsGet,
    agent_settings_set: settingsSet,
    agent_run_graph: runGraph,
    agent_session_reasoning_set: sessionReasoningSet,
    agent_productivity_list: require('./agent-library').productivity,
    agent_session_budget_set: require('./agent-productivity').setBudget,
    agent_deliverables_list: require('./agent-library').library,
    agent_deliverable_reveal: require('./agent-library').reveal,
    agent_messages_list: messagesList,
    agent_messages_page: messagesPage,
    agent_messages_search: messagesSearch,
    agent_message_origin: messageOrigin,
    agent_rooms_list: roomsList,
    agent_inbox_list: (params) => require('./agent-work').inboxList(params),
    agent_suggestion_dismiss: (params) => require('./agent-work').dismissSuggestion(params),
    agent_memory_share: memoryShare,
    agent_memory_feedback: require('./agent-memory-feedback').feedback,
    agent_memory_consulted: require('./agent-memory-trace').consultedMemory,
    agent_message_send: messageSend,
    agent_message_status: messageStatus,
    agent_panel_reply: panelReply,
    agent_handoff: (params) => require('./agent-handoff').action(params),
    agent_session_threshold_set: require('./agent-compaction-threshold').setThreshold,
    agent_compact: (params) => compactionPolicy.compactContext(params?.session_id),
    agent_summary_resume: (params) => compactionPolicy.resumeSummary(params && params.session_id),
    agent_tools_list: toolsList,
    agent_tools_set: toolsSet,
    agent_turn_status: turnStatus,
    agent_turn_cancel: turnCancel,
    agent_attach: attach,
    agent_file_preview: filePreview,
    agent_file_info: fileInfo,
    agent_file_open_html: fileOpenHtml,
    agent_file_save: fileSave,
    agent_context_remove_file: contextRemoveFile,
    agent_workspace_set: workspaceSet,
    agent_browser: (params) => require('./agent-browser').browserAction(params, shared.browser),
    agent_profiles_list: profilesList,
    agent_profile_save: profileSave,
    agent_profile_delete: profileDelete,
    agent_profile_onboard: profileOnboard,
    agent_template_export: templateExport,
    agent_template_import: templateImport,
    agent_temporary_grants: async ({ session_id, revoke }) => {
      await requireSession(session_id);
      if (revoke) await bridge('agent_internal_grants_revoke', { session_id, temporary_key: revoke });
      const { temporary_grants = [] } = await bridge('agent_internal_approvals_pending', { session_id });
      return { grants: temporary_grants };
    },
    agent_approve: (p) => approve(p, true),
    agent_deny: (p) => approve(p, false),
    agent_effect_undo: effectUndo,
    agent_tasks_list: tasksList,
    agent_tasks_save: tasksSave,
    agent_tasks_cancel: tasksCancel,
    agent_tasks_pause: (params) => require('./agent-task-control').setTaskPaused(params),
    agent_tasks_stop: (params) => require('./agent-task-control').stopTaskRun(params),
    agent_tasks_run: tasksRun,
    agent_tasks_queue: tasksQueue,
    agent_tasks_respond: tasksRespond,
    agent_tasks_verify: tasksVerify,
  },
  _internal: {
    excelReconciliationHint,
    state: () => shared.state,
    shared,
    _providerOverrides: shared.providerOverrides,
  },
};
