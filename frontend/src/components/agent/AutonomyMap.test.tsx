import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api';
import PermissionPicker from './PermissionPicker';
import ModelPicker from './ModelPicker';
import ReasoningPicker from './ReasoningPicker';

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

it.each([
  { bottom: 700, left: 80, top: 540 },
  { bottom: 550, left: 378, top: 410 },
])('mantiene fijo el menú de escritorio y respeta su límite inferior de $bottom px', ({ bottom, left, top }) => {
  render(
    <div className="agent-composer-options" role="group" aria-label="Opciones del mensaje">
      <ReasoningPicker levels={['low', 'high']} value="low" model="Local" onChange={vi.fn()} disabled={false} />
    </div>,
  );
  const options = screen.getByRole('group', { name: 'Opciones del mensaje' });
  vi.spyOn(options, 'getBoundingClientRect').mockReturnValue(new DOMRect(76, 320, 296, bottom - 320));
  const trigger = screen.getByRole('button', { name: 'Razonamiento: Bajo' });
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 500, 288, 34));
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(140);
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog');
  expect(options).not.toContainElement(dialog);
  expect(dialog).toHaveClass('fixed');
  expect(dialog).toHaveStyle({ top: `${top}px`, left: `${left}px`, width: '288px' });
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(dialog).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it('despliega todos los selectores del chat hacia abajo y anima solo los clics de puntero', () => {
  const { trigger } = openPicker();
  const provider = {
    id: 'custom', label: 'Modelo local', custom: true, default_model: 'equipo/local',
    description: '', docs: '', editable_base_url: false, default_base_url: '', provider: 'openai',
    configured: true, has_key: true, key_masked: null, base_url: '', needs_key: false,
  };
  render(<ModelPicker compact providers={[provider]} value={{ provider: provider.id, model: provider.default_model }} onChange={vi.fn()} />);
  const model = screen.getByRole('button', { name: 'Elegir proveedor y modelo' });
  render(<ReasoningPicker levels={['low', 'high']} value="low" model="Local" onChange={vi.fn()} disabled={false} />);
  const reasoning = screen.getByRole('button', { name: 'Razonamiento: Bajo' });
  fireEvent.click(trigger);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120);
  for (const button of [trigger, model, reasoning]) {
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 400, 288, 34));
  }
  fireEvent.click(trigger, { detail: 1 });
  const expected = { width: '288px', top: '440px' };
  const permissions = screen.getByRole('menu', { name: 'Permisos del agente' });
  expect(permissions).toHaveStyle(expected);
  expect(permissions).toHaveClass('agent-popover-in');
  expect(screen.getByRole('menuitemradio', { checked: true })).toHaveFocus();
  fireEvent.keyDown(permissions, { key: 'Escape' });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  expect(screen.getByRole('menu')).not.toHaveClass('agent-popover-in');
  fireEvent.click(model, { detail: 1 });
  const dialog = screen.getByRole('dialog', { name: 'Modelos disponibles' });
  expect(dialog).toHaveStyle(expected);
  expect(dialog).toHaveClass('agent-popover-in');
  expect(within(dialog).queryByText('Personalizados')).not.toBeInTheDocument();
  expect(within(dialog).getByRole('option', { name: /Modelo local/ })).toHaveAttribute('title', 'Modelo local · equipo/local');
  const search = within(dialog).getByRole('combobox');
  fireEvent.change(search, { target: { value: 'zzz' } });
  expect(dialog).toHaveStyle({ ...expected, height: '120px' });
  expect(within(dialog).getByText('Sin coincidencias.')).toBeVisible();
  fireEvent.change(search, { target: { value: '' } });
  expect(dialog.style.height).toBe('');
  fireEvent.click(reasoning, { detail: 1 });
  const effort = screen.getByRole('dialog', { name: 'Nivel de razonamiento' });
  expect(effort).toHaveStyle(expected);
  expect(effort).toHaveClass('agent-popover-in');
  expect(screen.getByRole('slider')).toHaveFocus();
  expect(dialog).not.toBeInTheDocument();
});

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
