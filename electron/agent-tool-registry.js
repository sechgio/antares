'use strict';

const { channelFor } = require('./agent-channels');
const { usageCounts } = require('./agent-cache-telemetry');
const { shared, bridge, conversation, profiles, sessions, requireSession, ctx } = require('./agent-shared');
const mcpProxy = require('./agent-mcp-proxy');
const { normal } = mcpProxy;

const SUBAGENT_TOOL = 'subagent_run';

const SUBAGENT_DESCRIPTION_MAX = 80;
const SUBAGENT_MAX_DEPTH = 1;
const SUBAGENT_MAX_TASKS = 4;
const TOOLS_LOAD = 'tools_load';

const CORE_MODULES = new Set(['computer', 'documents', 'drafts', 'agent', 'plan']);
const CORE_TOOLS = new Set([SUBAGENT_TOOL, TOOLS_LOAD, 'task_schedule', ...mcpProxy.META]);
const MEMORY_TOOLS = ['memory_search', 'memory_explain', 'memory_remember', 'memory_forget', 'memory_tidy', 'procedure_learn'];

const MAX_LOADED_TOOLS = 25;

const MAX_DEFAULT_TOOLS = 102;

let backendCatalog = null;

async function backendToolSpecs() {
  const reply = await bridge('agent_internal_tools', backendCatalog ? { revision: backendCatalog.revision } : {});
  if (reply.unchanged && backendCatalog && reply.revision === backendCatalog.revision) {
    return { ...reply, tools: backendCatalog.tools.map((tool) => ({ ...tool })) };
  }
  if (reply.unchanged) {
    backendCatalog = null;
    return backendToolSpecs();
  }
  backendCatalog = reply.revision ? { revision: reply.revision, tools: reply.tools.map((tool) => ({ ...tool })) } : null;
  return reply;
}

async function allToolSpecs() {
  const { tools, credential_redaction } = await backendToolSpecs();
  shared.credentialRedaction = credential_redaction === true;
  for (const tool of tools) {
    if (tool.delegable === undefined) tool.delegable = tool.kind === 'backend' && tool.replay_safe === true;
  }
  const merged = new Map([...tools, require('./agent-profiles').PROFILE_PROPOSAL_TOOL].map((tool) => [tool.name, tool]));
  const scheduleTool = require('./agent-tasks').TOOL;
  merged.set(scheduleTool.name, scheduleTool);
  const reportTool = require('./agent-task-utils').TASK_REPORT_TOOL;
  merged.set(reportTool.name, reportTool);
  const eventTool = require('./agent-events').TOOL;
  merged.set(eventTool.name, eventTool);
  for (const tool of require('./agent-connections').forAgent([...nativeTools().nativeToolSpecs(), ...require('./agent-work').TOOLS])) {
    const current = merged.get(tool.name);
    merged.set(tool.name, {
      ...current,
      ...tool,
      ...(tool.inheritSchema && current ? { inputSchema: current.inputSchema } : {}),
    });
  }
  const saved = Object.values(await profiles()).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  if (saved.length > 0) {
    const tasks = require('./agent-tasks');
    for (const tool of [
      tasks.DELEGATE_TOOL,
      tasks.CHECK_TOOL,
      tasks.TRANSCRIPT_TOOL,
      tasks.MESSAGE_TOOL,
      tasks.STOP_TOOL,
      tasks.WAKE_TOOL,
      tasks.PROGRESS_NOTE_TOOL,
      require('./agent-rooms').TOOL,
    ]) {
      merged.set(tool.name, tool);
    }
    merged.set(SUBAGENT_TOOL, {
      name: SUBAGENT_TOOL,
      description:
        `Delega trabajo acotado en uno de los agentes guardados del usuario y devuelve el resultado con sus pasos y su rol. ` +
        `Por defecto solo lee; role=reviewer pide una revisión y role=worker solo funciona si la ficha del agente tiene ese rol, ` +
        `con cada efecto aprobado en esta conversación. Admiten task o hasta ${SUBAGENT_MAX_TASKS} tasks agrupadas. ` +
        `output_schema valida la respuesta como JSON Schema. No hay delegación recursiva (profundidad máxima ${SUBAGENT_MAX_DEPTH}). ` +
        `${shared.DELEGATION_GUIDE} ` +
        `Agentes disponibles: ${saved.map((profile) => `«${profile.name}» (${String(profile.description || 'agente personalizado').slice(0, SUBAGENT_DESCRIPTION_MAX)})`).join('; ')}.`,
      gated: false,
      kind: 'subagent',
      inputSchema: {
        type: 'object',
        properties: {
          agent: {
            type: 'string',
            description: 'Identificador del agente mencionado o nombre exacto y único del agente guardado',
          },
          task: { type: 'string', description: 'Encargo concreto y autocontenido para el subagente' },
          tasks: {
            type: 'array',
            minItems: 1,
            maxItems: SUBAGENT_MAX_TASKS,
            description: 'Encargos que se ejecutan en orden y se devuelven agrupados; no lo combines con task',
            items: {
              type: 'object',
              properties: {
                task: { type: 'string', description: 'Encargo concreto y autocontenido' },
                role: { type: 'string', enum: ['explorer', 'reviewer', 'worker'] },
                exclude_tools: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Herramientas que este encargo no debe usar',
                },
                output_schema: { type: 'object', description: 'JSON Schema que debe cumplir la respuesta' },
              },
              required: ['task'],
            },
          },
          role: {
            type: 'string',
            enum: ['explorer', 'reviewer', 'worker'],
            description: 'Rol del encargo; worker requiere que la ficha lo permita',
          },
          exclude_tools: {
            type: 'array',
            items: { type: 'string' },
            description: 'Sustrae herramientas de las que permite la ficha',
          },
          output_schema: { type: 'object', description: 'JSON Schema que debe cumplir la respuesta final' },
        },
        required: ['agent'],
      },
    });
  } else {
    merged.delete(SUBAGENT_TOOL);
    merged.delete('agent_delegate');
    merged.delete('agent_message');
    merged.delete('agent_check');
    merged.delete('agent_stop');
    merged.delete('agent_wake_parent');
    merged.delete('agent_progress_note');
    merged.delete('agent_room');
  }
  merged.set(TOOLS_LOAD, {
    name: TOOLS_LOAD,
    description:
      'Catálogo · tools_load (sin efectos): busca herramientas de Antares por nombre, texto o módulo ' +
      'y las habilita desde la siguiente ronda. Sin argumentos lista los módulos. Para crear un agente, carga profile_propose.',
    gated: false,
    kind: 'meta',
    module: 'agent',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Qué necesitas hacer o el nombre aproximado de la herramienta' },
        modules: { type: 'array', items: { type: 'string' }, description: 'Módulos cuyas herramientas quieres cargar' },
        names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Nombres exactos de herramientas para cargar, por ejemplo los que devuelve mcp_search',
        },
      },
    },
  });
  merged.set('sessions_search', {
    name: 'sessions_search',
    description:
      'Busca texto en conversaciones locales anteriores y devuelve fragmentos con su conversación y mensaje de origen. ' +
      'No busca razonamiento ni resultados de herramientas. Usa session_id para limitar la búsqueda a una conversación.',
    gated: false,
    kind: 'meta',
    module: 'agent',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200 },
        session_id: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 10 },
      },
      required: ['query'],
    },
  });
  const proxied = mcpProxy.proxiedServers([...merged.values()]);
  if (proxied.size) {
    for (const spec of merged.values()) {
      if (mcpProxy.isMcp(spec) && proxied.has(spec.mcp_server)) merged.set(spec.name, { ...spec, proxied: true });
    }
    for (const spec of mcpProxy.SPECS) merged.set(spec.name, spec);
  }
  return [...merged.values()].map((spec) => ({ ...spec, channel: channelFor(spec.name, spec.module) }));
}

function defaultToolNames(specs) {
  return require('./agent-work').defaultToolNames(specs, CORE_MODULES, CORE_TOOLS, MAX_DEFAULT_TOOLS);
}

function moduleToolNames(modules) {
  const wanted = new Set(modules);
  return [...shared.toolSpecs.values()].filter((spec) => wanted.has(spec.module)).map((spec) => spec.name);
}

const SEARCH_STOPWORDS = new Set([
  'para',
  'con',
  'los',
  'las',
  'del',
  'una',
  'uno',
  'unos',
  'unas',
  'que',
  'por',
  'como',
  'mas',
  'quiero',
  'necesito',
  'hacer',
  'este',
  'esta',
  'esto',
  'ese',
  'esa',
  'sus',
  'mis',
  'sobre',
  'desde',
  'hasta',
  'entre',
  'cuando',
  'donde',
  'todo',
  'todos',
  'toda',
  'todas',
  'muy',
  'sin',
  'hay',
  'puedes',
  'favor',
  'usuario',
  'requiere',
  'aprobacion',
  'solo',
  'lectura',
  'efecto',
  'the',
  'and',
  'for',
  'with',
]);

function rankTools(specs, args, enabled) {
  const modules = Array.isArray(args.modules) ? args.modules.map(String) : [];
  const query = normal(args.query);
  const words = query.split(/[^a-z0-9_]+/).filter((word) => word.length > 2 && !SEARCH_STOPWORDS.has(word));
  const catalog = require('../shared/agent-modules.json').modules;
  const hints = (module) => normal([module, catalog[module]?.label, ...(catalog[module]?.aliases || [])].join(' '));
  const score = (spec) => {
    if (modules.includes(spec.module)) return 100;
    if (words.includes(normal(spec.name))) return 50;
    const name = normal(spec.name);
    const hint = hints(spec.module);
    const description = normal(`${spec.label || ''} ${spec.description || ''}`);
    return words.reduce(
      (total, word) =>
        total + (name.includes(word) ? 3 : 0) + (hint.includes(word) ? 2 : 0) + (description.includes(word) ? 1 : 0),
      0,
    );
  };
  const scored = specs
    .map((spec) => [spec, score(spec), Number(enabled.has(spec.name))])
    .filter(([, value]) => value > 0)
    .sort(([, aScore, aLoaded], [, bScore, bLoaded]) => bScore - aScore + (aLoaded - bLoaded) / 2);
  const floor = scored.length ? Math.ceil(scored[0][1] / 2) : 0;
  return scored
    .filter(([, value]) => value >= floor)
    .slice(0, MAX_LOADED_TOOLS)
    .map(([spec]) => spec);
}

async function loadTools(args, sessionId, context) {
  const conv = await conversation(sessionId);
  const enabled = new Set((await conv.agent(context)).tools.map((tool) => tool.name));
  const allows = await profileToolFilter(await requireSession(sessionId));
  const specs = [...shared.toolSpecs.values()].filter(
    (spec) =>
      (spec.kind !== 'meta' ||
        [
          'task_schedule',
          'agent_delegate',
          'agent_message',
          'agent_check',
          'agent_stop',
          'agent_room', 'work_item', 'agent_mail', 'look_around', 'skills_guide', 'agent_report',
          'profile_propose', 'connection_request',
          'wait_event',
          ...mcpProxy.META,
        ].includes(spec.name)) &&
      (!allows || allows(spec.name)),
  );
  const modules = Array.isArray(args.modules) ? args.modules.map(String) : [];
  const names = Array.isArray(args.names) ? args.names.map(String) : [];
  const words = normal(args.query)
    .split(/[^a-z0-9_]+/)
    .filter((word) => word.length > 2);
  if (!modules.length && !words.length && !names.length) {
    const catalog = new Map();
    for (const spec of specs) {
      const id = spec.module || 'otros';
      const item = catalog.get(id) || { module: id, tools: 0, loaded: 0 };
      item.tools += 1;
      if (enabled.has(spec.name)) item.loaded += 1;
      catalog.set(id, item);
    }
    return {
      text: JSON.stringify({ modules: [...catalog.values()].sort((a, b) => a.module.localeCompare(b.module)) }),
    };
  }
  const found = names.length
    ? specs.filter((spec) => names.includes(spec.name)).slice(0, MAX_LOADED_TOOLS)
    : rankTools(specs, args, enabled);
  const added = found.filter((spec) => !enabled.has(spec.name)).map((spec) => spec.name);
  const text = JSON.stringify({
    loaded: added,
    already_enabled: found.filter((spec) => enabled.has(spec.name)).map((spec) => spec.name),
    tools: found.map((spec) => ({
      name: spec.name,
      module: spec.module || null,
      gated: !!spec.gated,
      description: String(spec.description || '').slice(0, 160),
    })),
    ...require('./agent-connections').catalogAvailability({ names, specs, found, allows, limit: MAX_LOADED_TOOLS }),
  });
  return { text, control: { addTools: added } };
}

function nativeTools() {
  return shared.nativeTools || require('./agent-native-tools');
}

function browserProfileId(session) {
  const profile = session.profile;
  return profile?.portable ? `portable:${profile.id}` : profile?.id;
}

async function nativeContext(name, sessionId, params) {
  const profileId = name.startsWith('web_') ? browserProfileId(await requireSession(sessionId)) : undefined;
  return nativeTools().nativeToolContext(name, sessionId, params, profileId);
}

async function sessionProfile(session) {
  const id = session && session.profile && !session.profile.portable ? session.profile.id : null;
  return id ? (await profiles())[id] || null : null;
}

function profileDenied(profile) {
  const denied = new Set((profile && profile.tools_deny) || []);
  if (profile && profile.memory_scope === 'none') for (const name of MEMORY_TOOLS) denied.add(name);
  return denied;
}

function profileFilter(profile) {
  const denied = profileDenied(profile);
  if (!profile || (!Array.isArray(profile.tools) && !denied.size)) return null;
  const allowed = Array.isArray(profile.tools) ? new Set(profile.tools) : null;
  return (name) => (!allowed || allowed.has(name)) && !denied.has(name);
}

async function profileToolFilter(session) {
  return require('./agent-memory-trace').filterMemoryTools(session, profileFilter(await sessionProfile(session)), MEMORY_TOOLS);
}

function localDay(now = Date.now()) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const DEFAULT_UNATTENDED_DAILY_TOKENS = 2_000_000;

async function budgetFor(profile, limit) {
  const doc = limit ? await shared.state.harness.snapshot(shared.state.ProfilesDoc, ctx()) : null;
  const entry = doc && doc.usage && doc.usage[profile.id];
  const day = localDay();
  const delegated = await bridge('agent_internal_profile_usage', {
    profile_id: profile.id,
    day,
    ...(profile.daily_usd ? { include_usd: true } : {}),
  });
  const used = (entry && entry.day === day ? Number(entry.tokens) || 0 : 0) + (Number(delegated.tokens) || 0);
  const tokensExhausted = limit > 0 && used >= limit;
  const usdExhausted = !tokensExhausted && profile.daily_usd > 0 && delegated.used_usd >= profile.daily_usd;
  return { limit, used, exhausted: tokensExhausted || usdExhausted, usdExhausted, day };
}

async function profileBudget(profile) {
  const limit = Number(profile && profile.daily_tokens) || 0;
  if (!limit && !profile?.daily_usd) return null;
  return budgetFor(profile, limit);
}

async function unattendedBudget(profile) {
  const limit = Number(profile && profile.daily_tokens) || 0;
  if (limit) return budgetFor(profile, limit);
  const day = localDay();
  const doc = await shared.state.harness.snapshot(shared.state.ProfilesDoc, ctx());
  const used = Object.values((doc && doc.usage) || {})
    .filter((entry) => entry && entry.day === day)
    .reduce((sum, entry) => sum + (Number(entry.tokens) || 0), 0);
  const usdExhausted = !!profile?.daily_usd && (await budgetFor(profile, 0)).usdExhausted;
  return {
    limit: DEFAULT_UNATTENDED_DAILY_TOKENS,
    used,
    exhausted: used >= DEFAULT_UNATTENDED_DAILY_TOKENS || usdExhausted,
    usdExhausted,
    day,
  };
}

async function usageRoutine(session) {
  if (session.delegation?.usage_routine_id) return session.delegation.usage_routine_id;
  const { harness, TasksDoc } = shared.state;
  const live = await harness.snapshot(shared.deps.pi.LiveDoc, session.conversationId, ctx());
  const first = live?.run?.inputs[0];
  if (!first) return '';
  const handle = await harness.submission(first, ctx());
  const submission = await handle?.status(ctx());
  const match = /^(schedule|queue):([^:]+)(?::|$)/.exec(submission?.requestId || '');
  if (!match) return '';
  const tasks = (await harness.snapshot(TasksDoc, ctx()))?.tasks;
  const task = tasks?.[match[2]];
  if (task?.status !== 'delivering' || (task.target_session_id || task.session_id) !== session.id) return '';
  const routine = task?.kind === 'queue' ? tasks[task.origin_task_id] : task;
  return routine && (routine.interval_ms > 0 || routine.trigger) ? routine.id : '';
}

async function recordDailyUsage(session, message) {
  const usage = usageCounts(message.usage);
  if (!session || !Object.values(usage).some(Boolean)) return;
  try {
    const privateUsage = session.incognito === true || session.delegation?.usage_private === true;
    await bridge('agent_internal_profile_usage_record', {
      profile_id: session.profile?.id || '',
      routine_id: session.conversationId && !privateUsage ? await usageRoutine(session) : '',
      private: privateUsage,
      provider: message.provider || session.provider || '',
      model: message.model || session.model || '',
      usage,
    });
  } catch {
    require('./app-log').appendLogEvent('WARN', 'agent.daily_usage_write_failed');
  }
}

async function recordProfileUsage(session, message) {
  await recordDailyUsage(session, message);
  const { usage } = message;
  const id = session && session.profile && !session.profile.portable ? session.profile.id : null;
  const tokens = (Number(usage && usage.input) || 0) + (Number(usage && usage.output) || 0);
  if (!id || !tokens) return;
  const day = localDay();
  await shared.state.harness.commit(async (tx) => {
    const doc = await tx.doc(shared.state.ProfilesDoc);
    if (!doc.profiles[id]) return;
    doc.usage ||= {};
    const entry = doc.usage[id];
    doc.usage[id] = { day, tokens: (entry && entry.day === day ? Number(entry.tokens) || 0 : 0) + tokens };
  }, ctx());
}

function profileInitialTools(profile, specs) {
  const available = new Set(specs.map((spec) => spec.name));
  const allows = profileFilter(profile);
  const base =
    profile && Array.isArray(profile.tools)
      ? profile.tools.filter((name) => available.has(name))
      : defaultToolNames(specs);
  return allows ? (base || [...available].filter(require('./agent-work').isInitialTool)).filter(allows) : base;
}

async function toolEnabled(sessionId, name, context) {
  const session = (await sessions())[sessionId];
  const profile = await sessionProfile(session);
  const allows = require('./agent-memory-trace').filterMemoryTools(session, profileFilter(profile), MEMORY_TOOLS);
  if (allows?.(name) === false && !require('./agent-profiles').allowsPendingOnboardingSave(session, profile, name)) return false;
  const conv = await conversation(sessionId);
  return (await conv.agent(context)).tools.some((tool) => tool.name === name);
}

module.exports = {
  nativeTools,
  browserProfileId,
  nativeContext,
  profileToolFilter,
  toolEnabled,
  allToolSpecs,
  normal,
  sessionProfile,
  loadTools,
  profileFilter,
  profileBudget,
  usageRoutine,
  recordDailyUsage,
  recordProfileUsage,
  TOOLS_LOAD,
  defaultToolNames,
  moduleToolNames,
  rankTools,
  localDay,
  DEFAULT_UNATTENDED_DAILY_TOKENS,
  unattendedBudget,
  profileInitialTools,
};
