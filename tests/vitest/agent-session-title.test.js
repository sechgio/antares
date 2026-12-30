import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { sessionTitleFrom } = require('../../electron/agent-runtime');

it('el título de la conversación usa la primera línea con las menciones de agentes legibles', () => {
  const bots = new Map([['b1', { name: 'Ana' }]]);
  expect(sessionTitleFrom('  @bot:b1 revisa   el informe\nsegunda línea', bots)).toBe('@Ana revisa el informe');
  expect(sessionTitleFrom('@bot:otro hola', bots)).toBe('@bot:otro hola');
  expect(sessionTitleFrom('x'.repeat(80), bots)).toHaveLength(60);
  expect(sessionTitleFrom('   \nresto', bots)).toBe('resto');
  expect(sessionTitleFrom('   ', bots)).toBe('');
});

it('evita dejar conectores al final y cambia de tema solo una vez salvo título manual', () => {
  const { updateTitle } = require('../../electron/agent-titles');
  const title = sessionTitleFrom('Analizar los metros por distrito en una tabla comparativa y gráficos de resumen', new Map());
  expect(title).toBe('Analizar los metros por distrito en una tabla comparativa');
  const session = { title: 'Conversación' };
  updateTitle(session, title);
  updateTitle(session, 'Redacta un correo al equipo');
  updateTitle(session, 'Buscar noticias en la web');
  expect(session.title).toBe('Redacta un correo al equipo');
  const edited = { title: 'Conversación', title_origin: 'manual' };
  updateTitle(edited, title);
  expect(edited.title).toBe('Conversación');
});

it('conserva la posición y la mayor secuencia al reconectar', () => {
  const { stableEntries } = require('../../electron/agent-projection');
  expect(stableEntries([{ id: 1, seq: 1 }, { id: 2 }, { id: 1, seq: 3 }, { id: 1, seq: 2 }]))
    .toEqual([{ id: 1, seq: 3 }, { id: 2 }]);
});
