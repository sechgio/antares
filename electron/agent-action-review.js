'use strict';

const pending = new Set();
let skillLocations = new Map();
let lastSkillReview;

function scope(method, input, review) {
  const library = 'Biblioteca local de Antares. Los chats con acceso a esta habilidad podrán usar sus instrucciones.';
  switch (method) {
    case 'agent_embeddings_set':
      if (input.enabled)
        return [
          'Activar búsqueda semántica de memoria',
          'Las consultas, los recuerdos y fragmentos de chats autorizados se enviarán a este proveedor para todos los perfiles.',
          input.url,
          input.model,
        ];
      break;
    case 'agent_skill_create':
      return [
        input.expected_revision_id ? 'Aprobar nueva versión de la habilidad' : 'Crear habilidad',
        library,
        input.name,
        input.description,
        input.body,
      ];
    case 'agent_skill_decide':
      if (input.action !== 'dismiss') return ['Guardar habilidad sugerida', library, input.content];
      break;
    case 'agent_skill_approve':
      if (typeof input.enabled === 'boolean')
        return [input.enabled ? 'Activar habilidad inicial' : 'Desactivar habilidad inicial', library, input.skill_id];
      if (review) return [`Revisar habilidad «${review.skill.name}»`, library];
      return ['Permitir la habilidad revisada', library, input.skill_id];
    case 'agent_tasks_save':
      return [
        input.id ? 'Modificar encargo' : 'Crear encargo',
        'Chat ' + input.session_id + (input.agent ? ' · Agente ' + input.agent : ''),
        input.content,
        input.condition,
        input.due_at,
        input.timezone,
        input.cron,
        input.every_minutes && 'Cada ' + input.every_minutes + ' minutos',
        input.trigger && JSON.stringify(input.trigger),
        input.silent ? 'Se ejecutará en silencio' : null,
      ];
    case 'agent_profile_save':
      if (!input.id || input.share_chats)
        return [
          input.id ? 'Compartir chats del agente' : 'Crear agente',
          input.name,
          input.share_chats ? 'Otros agentes podrán consultar sus chats.' : 'Perfil local de Antares.',
          'Herramientas · ' + (input.tools == null ? 'Todas las habilitadas' : input.tools.join(', ') || 'Ninguna'),
          input.tools_deny?.length && 'Excluidas · ' + input.tools_deny.join(', '),
          input.folder_ids?.length && 'Carpetas seleccionadas para sus chats · ' + input.folder_ids.length,
          input.skill_ids != null && 'Habilidades seleccionadas · ' + input.skill_ids.length,
          input.flow_routines?.length && 'Rutinas sin activar · ' + input.flow_routines.length,
          ...(input.flow_routines ?? []).map((item) => item.content),
          input.memory_scope === 'shared-read' && 'Podrá leer la memoria compartida.',
          input.instructions,
          input.start_step,
          input.close_step,
          input.starter,
        ];
      break;
    case 'agent_template_import':
      return [
        'Importar agente en Antares',
        'Revisa las instrucciones y rutinas de la plantilla.',
        JSON.stringify(input.template),
      ];
    case 'agent_template_export':
      return [
        'Copiar plantilla de agente',
        'Sus instrucciones y rutinas quedarán disponibles en el portapapeles.',
        input.id,
      ];
  }
}

async function reviewAction(method, input, run) {
  if (method === 'agent_skills_list' && input.include_reviewable) {
    const result = await run(input);
    skillLocations = new Map(result.skills.map((skill) => [skill.review_id ?? skill.id, skill.location]));
    return result;
  }
  if (method === 'agent_skill_review' && !input.portable) {
    const result = await run(input);
    lastSkillReview =
      result.review?.pending && result.review.skill?.name
        ? { ...result.review, id: input.skill_id, location: skillLocations.get(input.skill_id) }
        : undefined;
    if (result.review?.versions?.length) {
      result.review.versions = await require('./agent-skill-usage').metrics(input.skill_id, result.review.versions);
    }
    return result;
  }
  const centered = method === 'agent_skill_approve' && typeof input.enabled !== 'boolean';
  const review =
    centered && lastSkillReview && lastSkillReview.id === input.skill_id && lastSkillReview.hash === input.hash
      ? lastSkillReview
      : undefined;
  const details = scope(method, input, review);
  const launch = method === 'agent_tasks_run' || method === 'agent_summary_resume' || method === 'agent_panel_reply';
  if (!details && !launch) return run(input);
  const key = method + ':' + (input.id || input.session_id || input.skill_id || '');
  if (pending.has(key)) throw new Error('La acción ya está pendiente.');
  pending.add(key);
  try {
    if (details) {
      const [message, ...lines] = details;
      const win = require('./window-manager').getMainWindow();
      if (centered) lastSkillReview = undefined;
      const { response } = await require('./confirmation-bar').confirmInApp(win, {
        message,
        detail: require('./turn-log').redactText(lines.filter(Boolean).join('\n')),
        centered,
        review,
        buttons: [review ? 'Aprobar habilidad' : 'Confirmar', 'Cancelar'],
        cancelId: 1,
        defaultId: 1,
      });
      if (response !== 0) throw new Error('Acción cancelada');
    }
    return await run(input);
  } finally {
    pending.delete(key);
  }
}

module.exports = { reviewAction };
