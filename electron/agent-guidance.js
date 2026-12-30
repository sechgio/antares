'use strict';

const CSV_CHANGE =
  /\b(?:mejor|en vez de|cambia|en lugar de|prefiero|en formato|instead|switch|change|rather|usa|use)\b.{0,60}\bcsv\b|\bcsv (?:instead|en vez de)\b/i;
const priorFormat = /\.(?:xlsx?|xlsm)$/i;

function updateGuidance(turn, text) {
  if (turn.requestText === text) return;
  const previous = turn.requestText;
  turn.requestText = text;
  if (!previous || !text || /^(?:¿?c[oó]mo vas|status|ok|gracias|thanks)[?.!]*$/i.test(text)) return;
  if (turn.previewOnly || turn.planOnly) return;
  if (turn.currentPlan) turn.revisePlan = true;
  turn.csvChange = CSV_CHANGE.test(text);
  turn.acknowledge = true;
  if (turn.missingFile) delete turn.missingFile;
}

function guidance(turn) {
  if (!turn.acknowledge && !turn.revisePlan) return '';
  return [
    'Confirma en una frase la corrección del usuario y su consecuencia. Conserva lo compatible y adapta lo reversible sin detenerte.',
    turn.csvChange &&
      'En CSV entrega un archivo por hoja y valores calculados en vez de fórmulas. No sobrescribas el Excel.',
    turn.revisePlan &&
      'Antes de continuar, actualiza el plan con task_plan. Corrige también el objetivo, las restricciones y los criterios afectados.',
  ]
    .filter(Boolean)
    .join(' ');
}

function revisionBlock(turn, call) {
  if (!turn) return;
  if (turn.revisePlan && !['task_plan', 'task_reflect', 'status_set', 'tools_load'].includes(call.name))
    return { block: 'Actualiza primero el plan para reflejar la corrección del usuario.' };
  if (turn.csvChange && ['fs_write', 'fs_edit'].includes(call.name) && priorFormat.test(call.arguments?.path))
    return { block: 'El usuario cambió la entrega a CSV. Conserva intacto el libro de Excel.' };
}

function revisionError(turn, plan) {
  if (!turn.revisePlan || !turn.csvChange) return;
  if (![plan.goal, ...plan.steps.map((s) => s.title)].some((value) => /\bcsv\b/i.test(value)))
    return 'El plan todavía no refleja la entrega en CSV.';
}

function annotate(message, turn) {
  message.response_language = turn.language;
  if (!turn.acknowledge || !Array.isArray(message.content)) return;
  const text = message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join(' ');
  if (message.stopReason !== 'toolUse') return;
  turn.acknowledge = false;
  if (!turn.csvChange || /(?:fórmulas|formulas|valores calculados|calculated values)/i.test(text)) return;
  const note =
    turn.language === 'en'
      ? 'I’ll switch to CSV and export each sheet separately with calculated values instead of formulas.'
      : 'Cambio la entrega a CSV y separo cada hoja en un archivo con los valores calculados, porque CSV no conserva las fórmulas del libro.';
  message.content.unshift({ type: 'text', text: note + (text ? '\n\n' : '') });
}

module.exports = { updateGuidance, guidance, annotate, revisionBlock, revisionError };
