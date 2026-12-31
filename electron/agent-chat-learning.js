'use strict';

const { hash } = require('node:crypto');
const { shared, bridge, ctx, sessions, profiles } = require('./agent-shared');
const { eligible } = require('./agent-skill-candidates');
const { profileFilter } = require('./agent-tool-registry');
const limits = require('../shared/agent-context.json').skillCrystallize;

const GOALS = [
  [/resum|sintetiz|summari/, 'resumir', 'un resumen con los puntos principales y las fuentes'],
  [/revis|verific|comprob|comprueb|check|audit/, 'revisar', 'los hallazgos y diferencias comprobadas'],
  [/ordena|organiz|clasific|sort/, 'organizar', 'la relación de elementos y sus destinos comprobados'],
  [/actualiz|edit|corrig|update/, 'actualizar', 'los cambios guardados y los valores comprobados'],
  [/redact|escrib|prepar|draft/, 'redactar', 'un borrador para revisar'],
  [/busca|investig|search|research/, 'investigar', 'los resultados con referencias verificables'],
  [/analiz|calcula|analy/, 'analizar', 'los cálculos y las conclusiones contrastadas'],
];
const LABELS = {
  fs_list: 'Listar los elementos de la carpeta autorizada',
  fs_read: 'Leer el archivo autorizado',
  file_read: 'Consultar el contenido del documento',
  excel_read_range: 'Leer el rango indicado del libro',
  excel_update_range: 'Actualizar solo las celdas solicitadas',
  gsheets_read: 'Consultar los datos de la hoja',
  mail_draft: 'Preparar un borrador sin enviarlo',
  web_open: 'Abrir la fuente para comprobar su contenido',
  web_read: 'Leer la fuente consultada',
};

function goalOf(text) {
  const input = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  return (
    GOALS.find(([pattern]) => pattern.test(input)) ?? [null, 'procesar', 'el resultado solicitado con su comprobación']
  );
}

function samples(entries, session) {
  const result = [];
  let goal;
  let words;
  let tools = [];
  for (const entry of entries) {
    const msg = entry.model?.[0];
    if (!msg) continue;
    if (entry.kind === 'pi.user') {
      const input = require('./agent-projection').userTextOf(msg);
      if (input.startsWith(shared.CHECK_MARKER)) continue;
      goal = input && !input.startsWith(shared.CONTEXT_MARKER) ? goalOf(input) : null;
      if (goal)
        words = new Set(
          input
            .toLowerCase()
            .match(/[\p{L}\d]+/gu)
            ?.slice(0, 40),
        );
      tools = [];
    }
    if (!goal) continue;
    if (entry.kind === 'pi.tool-result') {
      const name = msg.toolName;
      if (msg.isError || /^(?:skills_|memory_|procedure_|session|agent_|profile_|mcp_|subagent)/.test(name))
        goal = null;
      else if (
        /^[a-z][a-z_]{1,63}$/.test(name) &&
        shared.toolSpecs.get(name)?.kind === 'backend' &&
        tools.at(-1) !== name
      )
        tools.push(name);
    }
    if (entry.kind !== 'pi.assistant' || (!msg.outcome && msg.stopReason !== 'stop')) continue;
    const verified =
      msg.outcome === 'exito' &&
      tools.length > 0 &&
      tools.length <= 12 &&
      !msg.assessments?.some((check) => check.verdict !== 'cumple');
    result.push({ id: 'chat:' + session.id + ':' + entry.id, session: session.id, goal, tools, words, verified });
    goal = null;
  }
  return result;
}

function diagnose(current, history) {
  if (current.words.size < 2) return;
  const related = [current];
  let best = 0;
  for (const sample of history) {
    if (sample.id === current.id) continue;
    const sharedWords = [...current.words].filter((word) => sample.words.has(word)).length;
    if (sharedWords < 2) continue;
    const score = sharedWords / (current.words.size + sample.words.size - sharedWords);
    best = Math.max(score, best);
    if (score >= limits.similarity) related.push(sample);
  }
  if (!best) return;
  const count = new Set(related.map((r) => r.session)).size;
  const verified = related.filter((r) => r.verified).length;
  const reasons = [];
  if (best < limits.similarity) reasons.push('parecido_insuficiente');
  else {
    if (count < limits.sessions) reasons.push('pocas_sesiones');
    if (verified < limits.verified) reasons.push('sin_verificacion');
    if (!reasons.length) reasons.push('secuencia_distinta');
  }
  require('./agent-cache-telemetry').emit('agent.skill_skipped', {
    source: 'chat',
    reasons,
    sessions: count,
    similarity: best,
    verified,
  });
}

function draft(sample, matches, profile) {
  const [, goal, output] = sample.goal;
  const key = hash('sha256', JSON.stringify(['chat', profile.id, goal, sample.tools]));
  const steps = sample.tools.map(
    (name, i) =>
      i + 1 + '. ' + (LABELS[name] ?? 'Aplicar la operación indicada al recurso autorizado') + ' (' + name + ').',
  );
  const name = goal + '-' + sample.tools[0].replaceAll('_', '-').slice(0, 28) + '-' + key.slice(0, 6);
  const purpose = goal + ' con ' + sample.tools.join(', ');
  const content = [
    '---',
    'name: ' + name,
    'description: Para ' + purpose + '.',
    '---',
    '## Cuándo usarla',
    'Cuando el usuario pida ' + purpose + '.',
    '## Entradas que necesita',
    'El encargo actual, los recursos autorizados y el criterio de aceptación.',
    '## Pasos',
    ...steps,
    'Salida esperada · Entrega ' + output + '.',
    '## Reglas y restricciones',
    'Respeta el pedido actual y las aprobaciones. No reutilices rutas ni permisos de otro chat.',
    '## Cómo verificar el resultado',
    'Vuelve a leer el resultado en su destino y contrástalo con los datos de entrada y el pedido.',
    '## Errores conocidos y correcciones',
    'Si falta acceso o la comprobación falla, indica qué queda pendiente sin repetir escrituras.',
    '## Origen',
    'Patrón observado en ' + matches.length + ' encargos verificados.',
  ].join('\n');
  return {
    content,
    evidence: {
      key,
      profile: profile.id,
      version: 1,
      frequency: matches.length,
      last: Date.now(),
      sessions: [...new Set(matches.map((m) => m.session))],
      runs: matches.map((m) => m.id),
    },
  };
}

function permits(profile) {
  if (!profile || profile.memory_scope === 'none') return false;
  const allows = profileFilter(profile);
  return allows?.('skills_read') !== false && allows?.('session_read_turns') !== false;
}

async function recent(state, session, maxEntryId) {
  const conv = await state.harness.conversation(session.conversationId, ctx());
  const page = await conv.entries(maxEntryId ? { maxEntryId } : {}, 80, undefined, ctx());
  return samples(page.items.reverse(), session);
}

async function suggest(state, entry) {
  const map = await sessions();
  const session = map[shared.convToSession.get(entry.conversationId)];
  const id = session?.profile?.id;
  if (!id || !eligible(session, id)) return;
  const profile = (await profiles())[id];
  if (!permits(profile)) return;
  const runs = await recent(state, session, entry.id);
  const current = runs.at(-1);
  if (current?.id !== 'chat:' + session.id + ':' + entry.id) return;
  const threshold = current.goal[0] || current.tools.length > 1 ? 2 : 3;
  const matches = [];
  const observed = [];
  const other = Object.values(map)
    .filter((s) => s.id !== session.id && eligible(s, id))
    .sort((a, b) => b.updated_at - a.updated_at)
    .slice(0, 10);
  for (const source of [session, ...other]) {
    const history = source === session ? runs : await recent(state, source);
    observed.push(...history);
    if (current.verified)
      matches.push(
        ...history.filter((r) => r.verified && r.goal === current.goal && r.tools.join() === current.tools.join()),
      );
    if (matches.length >= threshold) break;
  }
  if (shared.state !== state) return;
  if (matches.length < threshold) return diagnose(current, observed);
  const fresh = await sessions();
  if (!matches.every((m) => eligible(fresh[m.session], id)) || !permits((await profiles())[id])) return;
  const proposal = draft(current, matches, profile);
  const row = await bridge('agent_internal_skill_suggest', proposal);
  if (row.key === proposal.evidence.key) require('./agent-projection').emitChanged({ skill_suggestions: 1 });
}

function observe(entry) {
  const message = entry.model?.[0];
  if (entry.kind !== 'pi.assistant' || !(message?.outcome || message?.stopReason === 'stop')) return;
  const state = shared.state;
  state.chatLearning = Promise.resolve(state.chatLearning)
    .then(() => suggest(state, entry))
    .catch((err) => console.warn('No se pudo preparar una sugerencia de habilidad del chat.', err?.name));
}

module.exports = { observe };
