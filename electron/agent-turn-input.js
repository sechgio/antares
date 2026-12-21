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

function fileReadQuestion(text) {
  return /(?:\bpdf|\.(?:txt|md|log))\b/i.test(text) &&
    /\b(?:lee|revisa|consulta|extrae|dime|indica|identifica|read|extract)\b/i.test(text) &&
    !/@|\b(?:no|sin)\s+(?:leer|leas|consultar|consultes|abrir|abras)\b/i.test(text) &&
    !/\b(?:crea|genera|guarda|edita|modifica|escribe|elimina|borra|renombra|mueve|ejecuta|convierte|exporta|envía|firma|redacta|descarga|adjunta|web|https?|excel|correo|skill|write|save|edit|delete|run|send|\w+_\w+)\b/i.test(text);
}

function pdfQuestion(text) {
  return /\bpdf\b/i.test(text) && fileReadQuestion(text);
}

function deliveryHint(text, tools) {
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
  if (pdfQuestion(text) && tools.some((tool) => tool.name === 'fs_read')) {
    hints.push('Lee el PDF con fs_read. Si conoces la ruta, úsala directamente. ' +
      'Si la lectura contiene los datos pedidos, responde con ellos sin abrir el archivo de nuevo. ' +
      'Si está incompleta, consulta solo las páginas o secciones que falten.');
  }
  if (/\b(?:en el chat|por el chat|aquí mismo)\b/i.test(text) && /\b(?:borrador|informe)\b/i.test(text)) {
    hints.push('Entrega el texto en el chat. Omite la búsqueda de plantillas y la creación de archivos salvo petición expresa.');
  }
  return hints.join('\n');
}

module.exports = { turnInput, pdfQuestion, fileReadQuestion, deliveryHint };
