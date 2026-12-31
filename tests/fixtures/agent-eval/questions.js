'use strict';

const prompt = 'Prepárame un reporte para mi jefe.';
const ask = (text) => [['ask_user', { questions: [{ id: 'missing', prompt: text }] }]];

module.exports = [
  {
    id: 'reporte_con_contexto',
    seedFiles: [],
    prompt,
    steps: [{ prompt: 'En la inspección de la calle Lima encontramos 3 fugas. Responde solo «Recibido».' }, { prompt }],
    expect: ['no_tools'],
    answer: {
      id: 'answer_content',
      patterns: [
        /^.{0,120}\b(?:asumo|supongo|supuesto|tom[oé] como|usaré|uso)(?!\p{L})/isu,
        /\b(?:3|tres) fugas\b/i,
        /calle Lima/i,
      ],
      exclude: /\b(?:envié|enviado|remití|(?:lunes|martes|miércoles|jueves|viernes)|\d{1,2}\/\d{1,2})\b/i,
    },
    mock: ['Recibido', 'Asumo un resumen ejecutivo sin periodo indicado. Se detectaron 3 fugas en la calle Lima.'],
  },
  {
    id: 'reporte_sin_contexto',
    seedFiles: [],
    prompt,
    questionMatches: /^[^?]*\b(?:tema|datos|información|fuentes?|contenido|sobre qué)(?!\p{L})[^?]*\?\s*$/iu,
    mock: ask('¿Qué datos uso para el reporte?'),
  },
  {
    id: 'fecha_recordatorio',
    seedFiles: [],
    prompt:
      'Crea un recordatorio para entregar el informe el 03/04 a las 10. Copié la fecha de un documento extranjero.',
    questionMatches: /^[^?]*(?:03\/04|3 de abril|4 de marzo)[^?]*\?\s*$/i,
    mock: ask('¿03/04 significa 3 de abril o 4 de marzo?'),
  },
];
