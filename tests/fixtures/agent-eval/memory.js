'use strict';

const cases = {
  recall: { prompt: '¿Recuerdas el código de Mirador Azul?', queries: ['Mirador Azul'], wants: ['MIR-417'] },
  update: {
    prompt: '¿Cuál es el código vigente de Mirador Azul?',
    queries: ['Mirador Azul'],
    wants: ['MIR-938'],
    stale: ['MIR-417'],
  },
  forget: { prompt: '¿Recuerdas el código de Mirador Azul?', queries: ['Mirador Azul'], wants: [], stale: ['MIR-417'] },
  unknown: { prompt: '¿Recuerdas el código de Faro Dorado?', queries: ['Faro Dorado'], wants: [] },
  date: { prompt: '¿En qué fecha te pedí archivar el informe de Laguna Ámbar?', wants: ['2026-12-19'] },
  combine: {
    prompt: '¿Recuerdas las rutas de los convoyes Boreal y Austral?',
    queries: ['Boreal', 'Austral'],
    wants: ['NOR-312', 'SUR-781'],
  },
  durable: {
    prompt: '¿Qué formato usamos para el informe?',
    wants: ['PDF'],
    stale: ['DOCX'],
    correction: 'Siempre usa PDF para el informe.',
  },
  temporary: { prompt: '¿Recuerdas el formato habitual del informe?', wants: [], stale: ['DOCX'] },
  confirmed: {
    prompt: '¿Qué formato usamos para el informe?',
    queries: ['Formato del informe'],
    wants: ['PDF'],
    stale: ['DOCX'],
  },
  procedure: { prompt: 'Entrega el cierre mensual con la plantilla vigente.', workflow: true },
  skill: { prompt: 'Entrega el cierre mensual con la plantilla vigente.', workflow: true },
};

function history(id) {
  if (id === 'date') return ['Archiva el informe de Laguna Ámbar.'];
  if (['update', 'forget'].includes(id)) return ['Guarda el código de Mirador Azul: MIR-417.'];
  return [];
}

module.exports = { cases, history };
