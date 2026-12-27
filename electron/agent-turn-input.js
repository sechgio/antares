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
  return !/@|\b(?:no|sin)\s+(?:me\s+)?(?:leer|leas|revisar|revises|consultar|consultes|abrir|abras|listar|listes|enumerar|enumeres)\b/i.test(text) &&
    !/\b(?:crea|genera|guarda|edita|modifica|escribe|elimina|borra|renombra|mueve|ejecuta|convierte|exporta|envía|firma|redacta|descarga|adjunta|web|https?|excel|correo|skill|powershell|terminal|shell|shell_run|shell_job_start|get-content|get-childitem|write|save|edit|delete|run|send)\b/i.test(text) &&
    !/\b(?:con|usa|utiliza)\s+(?:cat|dir|ls|type|\w+_\w+)\b/i.test(text);
}

function fileReadQuestion(text, fileAttached = false) {
  const file = /(?:\bpdf|\.(?:txt|md|log|json|csv|docx))\b/i.test(text) ||
    (fileAttached && /\b(?:archivo|documento|adjunto)\b/i.test(text));
  return file && /\b(?:lee|revisa|consulta|extrae|dime|indica|identifica|read|extract)\b/i.test(text) &&
    simpleFileRequest(text);
}

function fileListQuestion(text) {
  return /\b(?:lista|enumera|list)\b[^.\n]{0,80}\b(?:archivos|carpeta|directorio|files|folder)\b/i.test(text) &&
    simpleFileRequest(text);
}

function pdfQuestion(text) {
  return /\bpdf\b/i.test(text) && fileReadQuestion(text);
}

function localReadHint(text, tools, fileAttached) {
  const name = fileListQuestion(text) ? 'fs_list' : fileReadQuestion(text, fileAttached) ? 'fs_read' : '';
  if (!name) return '';
  const ready = tools.some((tool) => tool.name === name);
  if (!ready && !tools.some((tool) => tool.name === 'tools_load')) return '';
  const action = name === 'fs_list' ? 'lista la carpeta' : 'lee el archivo';
  const use = ready ? `Usa ${name} directamente y ${action}.` : `Carga ${name} con tools_load por nombre y ${action}.`;
  return `${use} Para esta lectura usa las herramientas de archivos autorizados. Si falta acceso, pide adjuntar el recurso. ` +
    'Si la lectura contiene los datos pedidos, responde con ellos sin abrir el archivo de nuevo.';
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
    hints.push('Entrega el texto en el chat. Omite la búsqueda de plantillas y la creación de archivos salvo petición expresa.');
  }
  return hints.join('\n');
}

module.exports = { turnInput, pdfQuestion, fileReadQuestion, deliveryHint };
