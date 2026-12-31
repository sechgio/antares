'use strict';

const { unwrapCompactionSummary } = require('./agent-request-budget');
const { shared } = require('./agent-shared');
const { messageText } = require('./agent-turn-state');

function turnInput(message) {
  if (message.role !== 'user') return '';
  const text = messageText(message.content, true);
  if (text.startsWith(shared.CHECK_MARKER) || unwrapCompactionSummary(text)) return '';
  if (!text.startsWith(shared.CONTEXT_MARKER)) return text;
  const scheduled = /^\nEncargo (?:programado por el usuario|en cola): ([\s\S]+?)\nLos datos de este encargo/.exec(
    text.slice(shared.CONTEXT_MARKER.length),
  );
  return scheduled?.[1] || '';
}

function simpleFileRequest(text) {
  return !/[@$]|\b(?:no|sin)\s+(?:me\s+)?(?:leer|leas|revisar|revises|consultar|consultes|abrir|abras|listar|listes|enumerar|enumeres|cruzar|cruces)\b/i.test(text) &&
    !/\b(?:crea|genera|guarda|edita|modifica|escribe|elimina|borra|renombra|mueve|ejecuta|convierte|exporta|envía|(?<!qu[eé] )firma|redacta|descarga|adjunta|web|https?|excel|correo|skill|powershell|terminal|shell|shell_run|shell_job_start|get-content|get-childitem|write|save|edit|delete|run|send)\b/i.test(text) &&
    !/\b(?:con|usa|utiliza)\s+(?:cat|dir|ls|type|\w+_\w+)\b/i.test(text);
}

const DOCUMENT_FORMAT = /\bel (pdf|txt|md|log|json|csv|docx)\b/i;

function fileReadQuestion(text, fileAttached = false) {
  const file = /(?:\bpdf|\.(?:txt|md|log|json|csv|docx))\b/i.test(text) || DOCUMENT_FORMAT.test(text) ||
    (fileAttached && /\b(?:archivo|documento|adjunto)s?\b/i.test(text));
  return file && /\b(?:lee|revisa|consulta|cruza|extrae|dime|indica|identifica|read|extract)\b/i.test(text) &&
    simpleFileRequest(text);
}

function fileListQuestion(text) {
  const listing = /\b(?:lista|enumera|list)\b[^.\n]{0,80}\b(?:archivos|carpeta|directorio|files|folder)\b/i.test(text);
  const counting = /\b(?:cuenta (?:los )?|cu[aá]ntos )archivos\b/i.test(text);
  return (listing || counting) && simpleFileRequest(text);
}

function pdfQuestion(text) {
  return /\bpdf\b/i.test(text) && fileReadQuestion(text);
}

function localReadTool(text, fileAttached = false) {
  return fileListQuestion(text) ? 'fs_list' : fileReadQuestion(text, fileAttached) ? 'fs_read' : '';
}

function localReadHint(text, tools, fileAttached) {
  const name = localReadTool(text, fileAttached);
  if (!name) return '';
  const ready = tools.some((tool) => tool.name === name);
  if (!ready && !tools.some((tool) => tool.name === 'tools_load')) return '';
  const format = ready && name === 'fs_read' && !fileAttached &&
    !/[\\/]|\.\w+\b|\b(?:adjuntos?|verifica|comprueba)\b/i.test(text) &&
    DOCUMENT_FORMAT.exec(text);
  if (format) return `Usa fs_read directamente con path="*.${format[1].toLowerCase()}" si desconoces el nombre. ` +
    'Solo lee una coincidencia única en la raíz del espacio de trabajo. Confirma que corresponde al pedido. ' +
    'Si basta, transcribe literalmente la etiqueta y el valor juntos en una línea por campo pedido, sin abrir el archivo de nuevo.';
  const use = ready ? `Usa ${name} directamente.` : `Carga ${name} con tools_load por nombre.`;
  const together = ready && tools.some((tool) => tool.name === (name === 'fs_list' ? 'fs_read' : 'fs_list')) &&
    /\b(?:lista|enumera|fotos|archivos|carpeta|directorio)\b/i.test(text) && /\.\w{1,6}\b/.test(text);
  if (together) return 'Si necesitas ambas, llama a fs_list y fs_read en la misma ronda para las rutas conocidas. ' +
    'Si basta, da cada resultado pedido una sola vez con los nombres exactos y su extensión, sin abrir el archivo de nuevo.';
  if (name === 'fs_list') return use + ' Usa path="." para la carpeta activa. file_count cuenta todos los archivos directos sin filtrar. ' +
    'Si faltan nombres, sigue con offset=next_offset. Avisa si se truncó el listado y no pudiste completarlo.';
  return use + (fileAttached ? ' Lee en paralelo los adjuntos independientes.' : '') +
    ' Si basta la lectura, responde solo con los datos pedidos. Si falta alguno, cita la evidencia literal sin especular.';
}

function deliveryHint(text, tools, fileAttached = false) {
  const hints = [];
  if (tools.some((tool) => tool.name === 'cua_window_state') && require('./agent-prompt-budget').computerReads(text).includes('cua_window_state')) {
    hints.push('Para leer un campo de Windows, usa cua_window_state con el pid y window_id verificados y su etiqueta en query. ' +
      'Si falta identificar la ventana, usa cua_list_windows. Si el resultado es único y completo, responde con el valor leído.');
  }
  if (tools.some((tool) => tool.name === 'web_find') && require('./agent-prompt-budget').computerReads(text).includes('web_find')) {
    hints.push('web_find ya está disponible. Úsala directamente en la página solicitada. ' +
      'Para responder usa el dato de visible_label o del texto visible de la coincidencia. ' +
      'La ref numérica identifica el control. Cuando tengas el dato, responde sin repetir la búsqueda.');
  }
  if (/\b(?:exactamente|formato exacto|sin texto adicional|exact format|exactly)\b/i.test(text)) {
    hints.push('Si se especificó un formato exacto, la respuesta completa debe ajustarse a él. ' +
      'Sustituye los campos por los datos vigentes, respetando las correcciones del usuario. ' +
      'No añadas comentarios, citas ni bloques de código salvo que los pida. Si falta un dato, no lo inventes.');
  }
  const local = localReadHint(text, tools, fileAttached);
  if (local) hints.push(local);
  if (/\b(?:en el chat|por el chat|aquí mismo)\b/i.test(text) && /\b(?:borrador|informe)\b/i.test(text)) {
    const report = /\btask_plan\b/i.test(text) && /\b(?:lee|leer|lectura)\b/i.test(text) &&
      !/\b(?:pasos|etapas)\s+(?:separad[oa]s|distint[oa]s)|\b(?:\d+|dos|tres|varios|varias) (?:pasos|etapas)\b|\b(?:no uses|sin) task_plan\b/i.test(text) &&
      tools.some((tool) => tool.name === 'task_plan') && tools.some((tool) => tool.name === 'fs_read')
      ? 'Para un paso de lectura y síntesis («Leer y redactar»), usa un único elemento en steps. ' +
        'Con ruta conocida, ábrelo in_progress con task_plan y fs_read en la misma ronda. ' +
        'Al terminar, márcalo done con evidencia en evidence (fuente y hallazgo) y entrega el texto completo en el mensaje final.'
      : 'Entrega el texto completo en el mensaje final. Cita los hallazgos pedidos y sus límites relevantes según la fuente. ' +
        'Menciona datos ausentes solo si afectan al resultado, sin inferir impedimentos.';
    hints.push(report + ' Omite la búsqueda de plantillas y la creación de archivos salvo petición expresa.');
  }
  if (tools.some((tool) => tool.name === 'status_set')) {
    hints.push('En cada ronda de trabajo con herramientas, incluye una sola llamada a status_set en paralelo con la acción inicial. ' +
      'Al cambiar de etapa o descubrir nuevos datos, concreta el objetivo en gerundio. Di qué estás comprobando o preparando, sin rutas ni datos privados. ' +
      'Si ya puedes responder, entrega la respuesta directamente. Nunca llames a status_set sola.');
  }
  return hints.join('\n');
}

module.exports = { turnInput, pdfQuestion, fileReadQuestion, localReadTool, deliveryHint };
