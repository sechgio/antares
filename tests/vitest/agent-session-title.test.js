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
