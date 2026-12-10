import { expect, it } from 'vitest';
import type { AgentMessage } from '../../api/agentApi';
import { resolveOpenUiEdit } from './openUiEdits';

const turn = (id: number, lang: string, block: string, role: AgentMessage['role'] = 'assistant'): AgentMessage => ({
  id,
  role,
  ts: id,
  content: '```' + lang + '\n' + block + '\n```',
});
const original = turn(
  1,
  'openui',
  'root = Dashboard("Obra", [Metric("Abiertas", "4"), Card("Sector", "Detalle", "Norte")])',
);
const change = 'base = "Obra", revision = 1\nwidget_2 = Card("Sector", "Detalle", "Sur")';
const next = 'base = "Obra", revision = 2\nwidget_1 = Metric("Abiertas", "2")';
const revised = turn(2, 'openui-edit', change);

it('reconstruye revisiones en orden después de recargar y mantiene los otros componentes', () => {
  expect(resolveOpenUiEdit(change, [original, revised], 2)).toMatchObject({
    number: 2,
    board: { widgets: [{ label: 'Abiertas', value: '4' }, { body: 'Sur' }] },
  });
  expect(resolveOpenUiEdit(next, [original, revised, turn(3, 'openui-edit', next)], 3)).toMatchObject({
    number: 3,
    board: { widgets: [{ label: 'Abiertas', value: '2' }, { body: 'Sur' }] },
  });
  expect(original.content).toContain('Norte');
});

it('no aplica sobre un título ambiguo, una revisión antigua, una base ausente o una copia del usuario', () => {
  for (const scope of [
    [revised],
    [turn(1, 'openui', original.content!, 'user'), revised],
    [original, { ...original, id: 3 }, revised],
    [original, revised, { ...revised, id: 3 }],
  ]) {
    expect(resolveOpenUiEdit(change, scope, scope.at(-1)?.id)).toBeNull();
  }
});

it('no aplica parcialmente si un destino es inexistente o el parche no está completo', () => {
  const invalid = change + '\nwidget_8 = Metric("Inexistente", "1")';
  expect(resolveOpenUiEdit(invalid, [original, turn(2, 'openui-edit', invalid)], 2)).toBeNull();
  expect(resolveOpenUiEdit(change, [original, { ...revised, partial: true }], 2)).toBeNull();
});

it('apunta a una pantalla concreta sin reescribir el resto del prototipo', () => {
  const demo = turn(
    1,
    'openui',
    'root = Dashboard("Demo", [Prototype([Screen("A", [Metric("Demo", "4")], []), Screen("B", [Metric("Demo", "5")], ["Aprobar"])])])',
  );
  const patch = 'base = "Demo", revision = 1\nscreen_2_widget_1 = Metric("Demo", "8")';
  expect(resolveOpenUiEdit(patch, [demo, turn(2, 'openui-edit', patch)], 2)).toMatchObject({
    board: { screens: [{ widgets: [{ value: '4' }] }, { widgets: [{ value: '8' }], choices: ['Aprobar'] }] },
  });
});
