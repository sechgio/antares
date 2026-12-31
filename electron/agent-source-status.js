'use strict';

const { fileReadQuestion } = require('./agent-turn-input');
const file = /\.(?:pdf|csv|tsv|txt|json|xlsx?|xlsm|docx?|md|png|jpe?g|zip|log)\b/gi;
const reads = new Set(['fs_read', 'file_read']);

function singleFile(text) {
  const names = text.match(file) || [];
  if (
    names.length > 1 ||
    /\b(?:task_plan|plan|pasos|compara|combina|cruza|fuentes|archivos|compare|merge|files|sources|además|también)\b/i.test(
      text,
    )
  )
    return false;
  if (/\b(?:genera|guarda|crea|escribe|edita|convierte|exporta|create|save|write|export|edit)\b/i.test(text))
    return false;
  return text.length <= 250 && (names.length === 1 || fileReadQuestion(text, true));
}

function observeSource(turn, name, args, result, failed) {
  if (result?.provider && /^connection_(required|missing_scopes|reauth_required|unavailable)$/.test(result.code)) {
    (turn.disconnected ??= new Map()).set(name, result.provider);
  } else if (!failed) turn.disconnected?.delete(name);
  if (!reads.has(name) || !turn.singleFile) return;
  if (!failed) {
    if (turn.missingFile?.path === args.path) delete turn.missingFile;
    return;
  }
  const denied =
    result?.code === 'permission' ||
    /sin permiso|acceso denegado|fuera de la carpeta|autoriza|no tienes acceso/i.test(result?.error);
  if (denied || result?.code === 'not_found' || /no existe|no se encontr[oó]|not found|enoent/i.test(result?.error))
    turn.missingFile = { path: args.path, denied };
}

function sourceBlock(turn, call) {
  if (turn?.missingFile)
    return { block: 'Falta el archivo solicitado. No sustituyas la fuente. Pide que lo adjunte o indique su ruta.' };
  if (turn?.singleFile && call.name === 'task_plan')
    return { block: 'Consulta corta de un archivo. Lee solo la fuente solicitada sin crear un plan.' };
}

function finishMissing(turn, answer) {
  const en = turn.language === 'en';
  const reason = turn.missingFile.denied
    ? en
      ? 'I could not access the requested file.'
      : 'No pude acceder al archivo solicitado.'
    : en
      ? 'I could not find the requested file.'
      : 'No encontré el archivo solicitado.';
  const next = en ? 'Attach it here or provide an accessible path.' : 'Adjúntalo aquí o indica una ruta accesible.';
  answer.content = [{ type: 'text', text: reason + ' ' + next }];
  answer.outcome = 'requiere_accion';
  answer.summary = reason;
  answer.missing_file = true;
}

module.exports = { singleFile, observeSource, sourceBlock, finishMissing };
