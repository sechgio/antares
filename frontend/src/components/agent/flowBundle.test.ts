import { expect, it } from 'vitest';
import { makeFlow, parseFlow, bindSkills } from './flowBundle';

const agent = {
  name: 'Inventario',
  description: 'Cuenta artículos',
  skill_ids: ['local-id'],
  instructions: 'Verifica los totales',
  start_step: 'Revisa los archivos',
  user: 'privado',
  tools: ['mail_send'],
  folders: [{ path: 'C:\\privado' }],
};
const skills = [{ id: 'local-id', name: 'tablas', description: 'privado' }];
const task = { content: 'Cuenta filas', interval_ms: 120000, output: 'privado' };

it('transporta instrucciones, skills y rutinas sin permisos, ubicaciones, resultados ni identificadores locales', () => {
  const raw = JSON.stringify(makeFlow(agent, skills, [task]));
  expect(raw).not.toMatch(/privado|local-id|mail_send/);
  const flow = parseFlow(raw);
  expect(flow.routines[0].every_minutes).toBe(2);
  expect(flow.agent.start_step).toBe('Revisa los archivos');
  expect(bindSkills(flow, [{ ...skills[0], id: 'destino' }])).toEqual(['destino']);
  expect(() => bindSkills(flow, [{ ...skills[0], review_status: 'pending' }])).toThrow();
});

it.each(['alguien@example.org', 'C:\\Personal\\archivo.pdf', 'token=123456', 'https://privado.pe', '+51 987 123 456'])(
  'impide exportar %s',
  (value) => {
    expect(() => makeFlow({ ...agent, instructions: value }, skills, [])).toThrow();
  },
);

it.each(['', '   '])('rechaza una condición vacía antes de importar (%s)', (condition) => {
  const flow = makeFlow(agent, skills, [task]);
  expect(() => parseFlow(JSON.stringify({ ...flow, routines: [{ ...flow.routines[0], condition }] }))).toThrow(
    /condition/,
  );
});

it('rechaza referencias duplicadas incluso tras normalizar espacios', () => {
  const flow = makeFlow(agent, skills, [task]);
  expect(() => parseFlow(JSON.stringify({ ...flow, skills: ['tablas', ' tablas '] }))).toThrow(/skills/);
});

it('rechaza campos de ejecución de un archivo ajeno', () => {
  const flow = makeFlow(agent, skills, [task]);
  expect(() => parseFlow(JSON.stringify({ ...flow, tools: ['mail_send'] }))).toThrow();
});
