'use strict';

const path = require('node:path');
const { validation, bridge } = require('./agent-shared');

function checkedIds(ids, pattern, max) {
  if (!Array.isArray(ids) || ids.length > max || ids.some((id) => typeof id !== 'string' || !pattern.test(id))) {
    throw validation('Revisa las skills y carpetas elegidas para este agente');
  }
  return [...new Set(ids)];
}

function folders(ids, current, takeAttachments) {
  if (ids === undefined) return current?.map(({ id, path }) => ({ id, path }));
  return checkedIds(ids, /^[a-f0-9]{18}$/, 20).map((id) => {
    const saved = current?.find((item) => item.id === id);
    if (saved) return { id, path: saved.path };
    const [item] = takeAttachments([id]);
    if (!item?.picked || item.kind !== 'folder' || !path.isAbsolute(item.path)) {
      throw validation('Elige una carpeta con el selector de carpetas');
    }
    return { id, path: item.path };
  });
}

const { credential, local } = require('../shared/agent-portable-text.json');
const privateText = new RegExp([credential, local, '@|[a-z]:[\\\\/]|(?:\\d[ ()-]*){8,}'].join('|'), 'i');

function portableField(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || privateText.test(value.normalize('NFKC'))) {
    throw validation('Revisa el texto de la rutina. Omite datos privados, rutas y credenciales.');
  }
  return value.trim();
}

function routineDraft(raw) {
  const { cron, every_minutes: interval, event } = raw;
  const item = { content: portableField(raw.content, 4000) };
  if (raw.condition !== undefined) item.condition = portableField(raw.condition, 2000);
  if ([cron, interval, event].filter((value) => value !== undefined).length !== 1)
    throw validation('Elige un único disparador');
  if (Number.isInteger(interval) && interval > 0 && interval <= 525600) return { ...item, every_minutes: interval };
  if (typeof cron === 'string' && /^[\d*, /-]{1,100}$/.test(cron)) return { ...item, cron };
  if (typeof event === 'string' && /^[a-z_]{1,50}$/.test(event)) return { ...item, event };
  throw validation('Disparador de flujo no válido');
}

function flowDrafts(params, current) {
  if (params.flow_routines === undefined) return current?.flow_routines;
  if (
    !Array.isArray(params.flow_routines) ||
    params.flow_routines.length > 100 ||
    JSON.stringify(params.flow_routines).length > 65536
  )
    throw validation('Revisa las rutinas del flujo');
  return params.flow_routines.map(routineDraft);
}

function fields(params, current, text, takeAttachments) {
  const start = text(params.start_step ?? current?.start_step, 'el paso de inicio', 2000);
  const close = text(params.close_step ?? current?.close_step, 'el paso de cierre', 2000);
  const skills = params.skill_ids === undefined ? current?.skill_ids : params.skill_ids;
  const routines = flowDrafts(params, current);
  const selected = folders(params.folder_ids, current?.folders, takeAttachments);
  return {
    ...(routines?.length && { flow_routines: routines }),
    ...(start && { start_step: start }),
    ...(close && { close_step: close }),
    ...(skills != null && { skill_ids: checkedIds(skills, /^[a-f0-9]{24}$/, 256) }),
    ...(selected?.length && { folders: selected }),
  };
}

function assertSkill(profile, id) {
  if (profile?.skill_ids && !profile.skill_ids.includes(id)) {
    throw validation('Esta skill no está habilitada para el agente');
  }
}

async function createSessionWithFolders(sessionId, profile, commit) {
  if (!profile?.folders?.length) return commit();
  const folders = profile.folders.map((item) => item.path);
  try {
    const result = await bridge('agent_internal_grants_add', { session_id: sessionId, paths: [], folders });
    if (result.rejected?.length || result.granted?.length !== folders.length) {
      throw validation(
        'Revisa las carpetas del agente. ' + (result.rejected?.[0]?.reason || 'No se pudo conceder acceso.'),
      );
    }
    await commit();
  } catch (error) {
    await bridge('agent_internal_grants_revoke', { session_id: sessionId });
    throw error;
  }
}

module.exports = { fields, assertSkill, createSessionWithFolders };
