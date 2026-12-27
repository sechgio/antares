import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api';
import PermissionPicker from './PermissionPicker';

function openPicker() {
  const onChange = vi.fn();
  render(
    <PermissionPicker value="auto" onChange={onChange} onFileRuleChange={vi.fn()} disabled={false} pending={0} rules={{}} globalRules={{}} />,
  );
  const trigger = screen.getByRole('button', { name: 'Permisos: Aprobar por mí' });
  fireEvent.click(trigger);
  return { trigger, onChange };
}

afterEach(() => vi.restoreAllMocks());

it('compara los tres modos y vuelve al selector sin cambiar el permiso', async () => {
  const preview = vi.spyOn(api, 'agentPolicyPreview').mockImplementation(async (mode) => [
    { action: 'web_open', label: 'Abrir una web', decision: mode === 'ask' ? 'ask' : 'allow', alwaysAsk: false },
    { action: 'mail_send', label: 'Enviar un correo', decision: 'ask', alwaysAsk: true },
    { action: 'terminal_denied', label: 'Terminal bloqueado', decision: 'block', alwaysAsk: false },
  ]);
  const { trigger, onChange } = openPicker();
  const selected = await screen.findByRole('menuitemradio', { name: /Aprobar por mí/ });
  const mapEntry = screen.getByRole('menuitem', { name: 'Qué permite cada modo' });
  fireEvent.keyDown(selected, { key: 'End' });
  expect(mapEntry).toHaveFocus();
  fireEvent.click(mapEntry);
  expect(screen.getByRole('status')).toHaveTextContent('Cargando permisos');

  const table = within(await screen.findByRole('table', { name: 'Qué permite cada modo' }));
  expect(table.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
    'Acción',
    'Solicitar aprobación',
    'Aprobar por mí',
    'Acceso completo',
  ]);
  for (const [rowName, decisions] of [
    [/Abrir una web/, ['Pregunta', 'Permite', 'Permite']],
    [/Enviar un correo Siempre pregunta/, ['Pregunta', 'Pregunta', 'Pregunta']],
    [/Terminal bloqueado/, ['Bloquea', 'Bloquea', 'Bloquea']],
  ] as const) {
    const cells = within(table.getByRole('row', { name: rowName })).getAllByRole('cell');
    expect(cells.map((cell) => cell.textContent)).toEqual(decisions);
  }
  expect(preview.mock.calls).toEqual([['ask'], ['auto'], ['full']]);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  expect(screen.getByRole('menuitemradio', { name: /Aprobar por mí/ })).toHaveAttribute('aria-checked', 'true');
  expect(onChange).not.toHaveBeenCalled();
});

it('puede cerrarse cuando el puente no ofrece la vista previa', async () => {
  const { trigger, onChange } = openPicker();
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Qué permite cada modo' }));
  expect(await screen.findByText(/no está disponible en esta versión/)).toBeVisible();
  expect(screen.queryByRole('table')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar mapa de permisos' }));
  expect(trigger).toHaveFocus();
  expect(onChange).not.toHaveBeenCalled();
});
