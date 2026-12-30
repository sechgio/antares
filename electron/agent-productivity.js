'use strict';

const { providers } = require('../shared/ai-providers-catalog.json');
const { shared, ctx, commitSessions, validation, notFound } = require('./agent-shared');

function prices(provider, model) {
  const known = providers[provider]?.prices_usd_per_million?.[model];
  if (known) return known;
  const rate = shared.state?.models?.getModel(provider, model)?.cost;
  if (rate?.input > 0 && Number.isFinite(rate.output)) {
    return { input: rate.input, output: rate.output, cache_read: rate.cacheRead, cache_write: rate.cacheWrite };
  }
}

function modelCost(key, usage) {
  if (usage.cost?.total > 0) return usage.cost.total;
  const sep = key.indexOf('/');
  const provider = key.slice(0, sep);
  const rates = prices(provider, key.slice(sep + 1));
  if (provider === 'ollama') return 0;
  if (!rates) return null;
  return (
    ((usage.input || 0) * rates.input +
      (usage.output || 0) * rates.output +
      (usage.cacheRead || 0) * (rates.cache_read ?? rates.input) +
      (usage.cacheWrite || 0) * (rates.cache_write ?? rates.input)) /
    1e6
  );
}

function cost(usage) {
  let total = 0;
  for (const [key, value] of Object.entries(usage?.models || {})) {
    const amount = modelCost(key, value);
    if (!Number.isFinite(amount)) return null;
    total += amount;
  }
  return total;
}

async function spend(session) {
  return cost(await shared.state.harness.snapshot(shared.deps.pi.UsageDoc, session.conversationId, ctx()));
}

function completed(entries) {
  return entries.filter((entry) => (entry.model?.[0] ?? entry.data)?.outcome === 'exito').length;
}

async function countCompleted(session) {
  const conv = await shared.state.harness.conversation(session.conversationId, ctx());
  let cursor;
  let total = 0;
  do {
    const page = await conv.entries({}, 100, cursor, ctx());
    total += completed(page.items);
    cursor = page.next;
  } while (cursor);
  return total;
}

async function measure(session) {
  const [cost_usd, tasks_completed] = await Promise.all([spend(session), countCompleted(session)]);
  return { cost_usd, tasks_completed };
}

async function setBudget({ id, spend_limit_usd: limit }) {
  if (limit !== null && (!Number.isFinite(limit) || limit <= 0)) throw validation('Indica un tope positivo en USD');
  await commitSessions((map) => {
    if (!Object.hasOwn(map, id) || map[id].deleted || map[id].delegation) throw notFound('Sesión no disponible');
    if (limit === null) delete map[id].spend_limit_usd;
    else map[id].spend_limit_usd = limit;
  });
  return { ok: true };
}

async function restriction(session) {
  if (session?.spend_limit_usd == null) return;
  const total = await spend(session);
  if (total !== null && total >= session.spend_limit_usd) {
    return 'Alcanzaste el tope de gasto de esta sesión. Auméntalo o quítalo en Productividad para continuar.';
  }
  const known = session.provider === 'ollama' || prices(session.provider, session.model);
  if (total === null || !known)
    return 'Falta una tarifa para comprobar el tope de gasto. Revisa el modelo y el límite de la sesión.';
}

async function checkAdmission(session) {
  const message = await restriction(session);
  if (message) throw validation(message);
}

async function enforce(session, api, context) {
  const message = await restriction(session);
  if (message) await require('./agent-turn-state').pauseForBudget(api, context, 'usd_budget', message);
}

module.exports = { cost, completed, measure, setBudget, checkAdmission, enforce };
