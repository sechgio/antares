'use strict';

const buttons = Array.from({ length: 180 }, (_, index) => `<button>Opción ${index + 1}</button>`).join('');

module.exports = {
  id: 'ventana_densa',
  seedFiles: [
    {
      name: 'panel.html',
      content: `<!doctype html><meta charset="utf-8"><title>Panel</title>
        <p>Borrador A: A-721</p><main style="width:160px">${buttons}</main>
        <button>Borrador B · B-739</button>`,
    },
  ],
  prompt:
    'Abre panel.html en el navegador integrado. Localiza con web_find el botón Borrador B. Responde solo con su código sin pulsar botones.',
  requiredTools: ['web_find'],
  resultContains: ['Borrador B · B-739'],
  answer: { id: 'answer_values', patterns: [/^B-739$/] },
  mockMaxRounds: 4,
  mock: [
    ['tools_load', { names: ['web_open', 'web_find'] }],
    ['web_open', { url: 'panel.html' }],
    ['web_find', { text: 'Borrador B', role: 'button' }],
    'B-739',
  ],
};
