'use strict';

const { bridge, sessions, requireSession, validation } = require('./agent-shared');
const { mapWithConcurrency } = require('./autoimg-concurrency');
const { measure } = require('./agent-productivity');

function visible(session) {
  return !session.deleted && !session.delegation && !session.incognito && !session.incognito_periods?.length;
}

async function query(session) {
  const { deliverables } = await bridge('agent_internal_artifacts', { session_id: session.id, include_outputs: true });
  if (!Array.isArray(deliverables)) throw validation('Actualiza el servicio local para consultar entregables.');
  return deliverables.map((file) => ({ ...file, session_id: session.id }));
}

function latest(list) {
  const files = new Map();
  for (const { session, items } of list) {
    for (const file of items) {
      const previous = files.get(file.id);
      if (
        !previous ||
        (previous.file.written_at || previous.session.updated_at) < (file.written_at || session.updated_at)
      ) {
        files.set(file.id, { session, file });
      }
    }
  }
  return [...files.values()].map((item) => item.file).sort((a, b) => b.modified_at - a.modified_at);
}

async function library() {
  const active = Object.values(await sessions()).filter(visible);
  const groups = await mapWithConcurrency(active, 4, async (session) => ({ session, items: await query(session) }));
  return { files: latest(groups) };
}

async function productivity() {
  const active = Object.values(await sessions()).filter((session) => !session.deleted && !session.delegation);
  const rows = await mapWithConcurrency(active, 4, async (session) => ({
    id: session.id,
    title: session.incognito ? 'Conversación privada' : session.title,
    profile: session.profile,
    spend_limit_usd: session.spend_limit_usd,
    ...(await measure(session)),
  }));
  return { sessions: rows };
}

async function reveal({ session_id, id }) {
  const session = await requireSession(session_id);
  if (!visible(session)) throw validation('Esta conversación es privada.');
  const file = (await query(session)).find((item) => item.id === id);
  if (!file?.path || file.mail) throw validation('El archivo ya no está disponible.');
  const target = await bridge('agent_internal_file_resolve', { session_id, resource: file.path });
  if (target.path !== file.path) throw validation('El archivo cambió. Actualiza la biblioteca.');
  require('electron').shell.showItemInFolder(target.path);
  return { opened: true };
}

module.exports = { library, productivity, reveal, latest, visible };
