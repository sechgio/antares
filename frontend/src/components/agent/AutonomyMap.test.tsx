import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api';
import PermissionPicker from './PermissionPicker';
import ModelPicker from './ModelPicker';
import ReasoningPicker from './ReasoningPicker';
import { ContextPicker } from './ContextUsage';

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
  { x: 76, bottom: 700, left: 378, top: 500 },
  { x: 76, bottom: 550, left: 378, top: 410 },
  { x: 700, bottom: 550, left: 406, top: 410 },
])('abre al lado del menú en x=$x y respeta su límite inferior de $bottom px', ({ x, bottom, left, top }) => {
  render(
    <div className="agent-composer-options" role="group" aria-label="Opciones del mensaje">
      <ReasoningPicker levels={['low', 'high']} value="low" model="Local" onChange={vi.fn()} disabled={false} />
    </div>,
  );
  const options = screen.getByRole('group', { name: 'Opciones del mensaje' });
  vi.spyOn(options, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, 320, 296, bottom - 320));
  const trigger = screen.getByRole('button', { name: 'Razonamiento: Bajo' });
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(x + 4, 500, 288, 34));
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

it('despliega todos los selectores del chat a la derecha y anima solo los clics de puntero', () => {
  const provider = {
    id: 'custom', label: 'Modelo local', custom: true, default_model: 'equipo/local',
    description: '', docs: '', editable_base_url: false, default_base_url: '', provider: 'openai',
    configured: true, has_key: true, key_masked: null, base_url: '', needs_key: false,
  };
  const { container } = render(
    <div className="agent-composer-options">
      <PermissionPicker value="auto" onChange={vi.fn()} onFileRuleChange={vi.fn()} disabled={false} pending={0} rules={{}} globalRules={{}} />
      <ModelPicker compact providers={[provider]} value={{ provider: provider.id, model: provider.default_model }} onChange={vi.fn()} />
      <ReasoningPicker levels={['low', 'high']} value="low" model="Local" onChange={vi.fn()} disabled={false} />
      <ContextPicker usage={{ input: 1500, output: 500, window: 8000 }} />
    </div>,
  );
  vi.spyOn(container.firstElementChild!, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 250, 296, 400));
  const trigger = screen.getByRole('button', { name: 'Permisos: Aprobar por mí' });
  const model = screen.getByRole('button', { name: 'Elegir proveedor y modelo' });
  const reasoning = screen.getByRole('button', { name: 'Razonamiento: Bajo' });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120);
  const context = screen.getByRole('button', { name: 'Contexto: 25%' });
  for (const button of [trigger, model, reasoning, context]) {
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(24, 400, 288, 34));
  }
  fireEvent.click(trigger, { detail: 1 });
  const expected = { width: '288px', top: '400px', left: '322px' };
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
  fireEvent.keyDown(search, { key: 'ArrowLeft' });
  expect(dialog).toBeInTheDocument();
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
  fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowLeft' });
  expect(effort).toBeInTheDocument();
  fireEvent.click(context, { detail: 1 });
  expect(effort).not.toBeInTheDocument();
  const details = screen.getByRole('dialog', { name: 'Opciones de contexto' });
  expect(details).toHaveStyle(expected);
  expect(details).toHaveTextContent('2 k / 8 k');
  fireEvent.keyDown(details, { key: 'Escape' });
  expect(context).toHaveFocus();
  expect(details).not.toBeInTheDocument();
});

it('ajusta el ancho a la derecha y vuelve a la fila si no cabe a ningún lado', () => {
  const { container } = render(
    <div className="agent-composer-options">
      <ReasoningPicker levels={['low', 'high']} value="low" model="Local" onChange={vi.fn()} disabled={false} />
    </div>,
  );
  const trigger = screen.getByRole('button', { name: 'Razonamiento: Bajo' });
  vi.spyOn(container.firstElementChild!, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 174, 296, 323));
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(34, 425, 288, 34));
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(140);
  const viewport = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(565);
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveStyle({ left: '332px', width: '225px', top: '357px' });
  viewport.mockReturnValue(430);
  fireEvent.resize(window);
  expect(dialog).toHaveStyle({ left: '34px', width: '288px', top: '279px' });
  viewport.mockReturnValue(1024);
  fireEvent.resize(window);
  expect(dialog).toHaveStyle({ left: '332px', width: '288px', top: '357px' });
  expect(screen.getByRole('slider')).toHaveFocus();
});

it('compara los tres modos y vuelve al selector sin cambiar el permiso', async () => {
  const preview = vi.spyOn(api, 'agentPolicyPreview').mockImplementation(async (mode) => [
    { action: 'web_open', label: 'Abrir una web', decision: mode === 'ask' ? 'ask' : 'allow', alwaysAsk: false },
    { action: 'mail_send', label: 'Enviar un correo', decision: mode === 'full' ? 'block' : 'ask', alwaysAsk: mode !== 'full' },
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
    [/Enviar un correo Pregunta/, ['Pregunta', 'Pregunta', 'Bloquea']],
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
