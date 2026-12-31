'use strict';

const str = { type: 'string' };

function tool(name, description, properties, required = ['action']) {
  return {
    name,
    kind: 'meta',
    module: 'agent',
    gated: false,
    replay_safe: name === 'skills_guide',
    description,
    inputSchema: { type: 'object', properties, required },
  };
}

const WORK_ITEM_TOOL = tool(
  'work_item',
  'Expediente del agente. add exige title y done_means. set usa expected_version. ' +
    'needs_you exige ask y en note su evidencia. waiting solo con espera externa. done y cancel escriben el diario. ' +
    'Guarda condiciones en constraints, opciones sin aprobar en explored, decisiones en decided, pendientes en next_step y obstáculos en blockers. ' +
    'scheduled_task_id enlaza un seguimiento existente. Actualiza la ficha con set si el usuario corrige el encargo. ' +
    'list, show, comment, link, journal.',
  {
    action: { ...str, enum: ['add', 'set', 'list', 'show', 'comment', 'link', 'journal', 'done', 'cancel'] },
    id: str,
    title: str,
    done_means: str,
    description: str,
    constraints: str,
    decisions: str,
    explored: str,
    decided: str,
    next_step: str,
    blockers: str,
    scheduled_task_id: str,
    status: { type: 'string', enum: ['in_progress', 'needs_you', 'waiting', 'done', 'cancelled'] },
    ask: str,
    options: { type: 'array', items: str },
    recommended: str,
    note: str,
    text: str,
    session_id: str,
    expected_version: { type: 'integer' },
  },
);

const MAIL_TOOL = tool(
  'agent_mail',
  'Correo de Antares. question y reply se llaman solas y terminan el turno. status no despierta. ' +
    'handoff cede el ítem si eres dueño y no eres worker ni delegado. Con item_id indica expected_version. ' +
    'Usa read para consultar el recibo y el chat de destino de cada mensaje.',
  {
    action: { type: 'string', enum: ['send', 'reply', 'read'] },
    type: { type: 'string', enum: ['question', 'handoff', 'status'] },
    to: { ...str, description: 'Destino por @Nombre, @bot:id, nombre exacto o ID del bot.' },
    chat: str,
    subject: str,
    body: str,
    item_id: str,
    mail_id: str,
    expected_version: { type: 'integer' },
  },
);

const LOOK_TOOL = tool('look_around', 'Propone hasta 5 mejoras por chat y día o las lista. No ejecuta el trabajo.', {
  action: { type: 'string', enum: ['suggest', 'list'] },
  title: str,
  why: str,
  ask: str,
});

const GUIDE_TOOL = tool('skills_guide', 'Protocolo de correo, expediente, memoria y cierre de esta versión.', {}, []);

const REPORT_TOOL = tool(
  'agent_report',
  'Cierre único del delegado. Llama sola con succeeded o failed y summary. El silencio no cierra.',
  { outcome: { type: 'string', enum: ['succeeded', 'failed'] }, summary: str },
  ['outcome', 'summary'],
);

const TOOLS = [WORK_ITEM_TOOL, MAIL_TOOL, LOOK_TOOL, GUIDE_TOOL, REPORT_TOOL];
const DELEGATED_TOOLS = TOOLS;

module.exports = { WORK_ITEM_TOOL, MAIL_TOOL, LOOK_TOOL, GUIDE_TOOL, REPORT_TOOL, TOOLS, DELEGATED_TOOLS };
