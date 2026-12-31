import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AgentReasoningEffort } from '../../api/agentApi';
import ReasoningPicker from './ReasoningPicker';

const levels: AgentReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

it('el modo rápido utiliza el nivel más bajo disponible y permite restablecerlo', () => {
  const change = vi.fn();
  const view = render(<ReasoningPicker levels={levels} value="high" model="modelo" onChange={change} disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Razonamiento: Alto' }));
  fireEvent.click(screen.getByRole('button', { name: 'Modo rápido' }));
  expect(change).toHaveBeenCalledWith('minimal');
  view.rerender(<ReasoningPicker levels={levels} value="minimal" model="modelo" onChange={change} disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Restablecer razonamiento a Bajo' }));
  expect(change).toHaveBeenLastCalledWith('low');
});

it('mantiene el nivel, el deslizador y el restablecimiento debajo de la fila cuando hay poca altura', () => {
  const change = vi.fn();
  render(<ReasoningPicker levels={levels} value="max" model="modelo" onChange={change} disabled={false} />);
  const trigger = screen.getByRole('button', { name: 'Razonamiento: Máximo' });
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, window.innerHeight - 105, 288, 34));
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveStyle({ top: `${window.innerHeight - 65}px`, maxHeight: '57px' });
  expect(within(dialog).queryByText('modelo')).toBeNull();
  const slider = within(dialog).getByRole('slider');
  expect(slider).toHaveFocus();
  fireEvent.change(slider, { target: { value: '2' } });
  expect(within(dialog).getByText('Medio')).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restablecer razonamiento a Bajo' }));
  expect(change).toHaveBeenCalledExactlyOnceWith('low');
});

it('muestra el modelo y previsualiza el esfuerzo sin guardarlo hasta soltar', () => {
  const change = vi.fn();
  render(<ReasoningPicker levels={levels} value="low" model="modelo-actual" onChange={change} disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Razonamiento: Bajo' }));
  const panel = within(screen.getByRole('dialog', { name: 'Nivel de razonamiento' }));
  expect(panel.getByText('modelo-actual')).toBeVisible();
  expect(panel.getByText('Mínimo')).toBeVisible();
  expect(panel.getByText('Máximo')).toBeVisible();
  expect(panel.getByRole('button', { name: 'Restablecer razonamiento a Bajo' })).toHaveTextContent('Restablecer');
  const slider = panel.getByRole('slider', { name: 'Nivel de razonamiento' });
  expect(slider).toHaveFocus();
  fireEvent.change(slider, { target: { value: '5' } });
  expect(slider).toHaveAttribute('aria-valuetext', 'Máximo');
  expect(change).not.toHaveBeenCalled();
  fireEvent.pointerUp(slider);
  expect(change).toHaveBeenCalledExactlyOnceWith('max');
});

it('guarda con teclado solo si cambia el nivel efectivo', () => {
  const change = vi.fn();
  render(<ReasoningPicker levels={['low', 'medium', 'high']} value="max" model="modelo" onChange={change} disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Razonamiento: Alto' }));
  const slider = screen.getByRole('slider');
  fireEvent.keyUp(slider, { key: 'ArrowRight' });
  expect(change).not.toHaveBeenCalled();
  fireEvent.change(slider, { target: { value: '1' } });
  fireEvent.keyUp(slider, { key: 'ArrowLeft' });
  expect(change).toHaveBeenCalledExactlyOnceWith('medium');
});

it.each([
  { supported: levels, expected: 'low', label: 'Bajo' },
  { supported: ['high', 'xhigh', 'max'] satisfies AgentReasoningEffort[], expected: 'high', label: 'Alto' },
])('restablece al valor predeterminado compatible: $label', ({ supported, expected, label }) => {
  const change = vi.fn();
  render(<ReasoningPicker levels={supported} value="max" model="modelo" onChange={change} disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Razonamiento: Máximo' }));
  fireEvent.click(screen.getByRole('button', { name: `Restablecer razonamiento a ${label}` }));
  expect(change).toHaveBeenCalledExactlyOnceWith(expected);
  expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', label);
});

it('cancela la previsualización con Escape y devuelve el foco', () => {
  const change = vi.fn();
  render(<ReasoningPicker levels={levels} value="low" model="modelo" onChange={change} disabled={false} />);
  const trigger = screen.getByRole('button', { name: 'Razonamiento: Bajo' });
  fireEvent.click(trigger);
  const slider = screen.getByRole('slider');
  fireEvent.change(slider, { target: { value: '5' } });
  fireEvent.keyDown(slider, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  expect(screen.getByRole('slider')).toHaveValue('1');
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('cierra cuando el foco sale del selector o se deshabilita', () => {
  const change = vi.fn();
  const { rerender } = render(<ReasoningPicker levels={levels} value="low" model="modelo" onChange={change} disabled={false} />);
  const trigger = screen.getByRole('button', { name: 'Razonamiento: Bajo' });
  fireEvent.click(trigger);
  fireEvent.blur(screen.getByRole('slider'), { relatedTarget: document.body });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(trigger);
  rerender(<ReasoningPicker levels={levels} value="low" model="modelo" onChange={change} disabled />);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toBeDisabled();
  expect(change).not.toHaveBeenCalled();
});

it('deshabilita la barra y el restablecimiento cuando solo hay un nivel', () => {
  render(<ReasoningPicker levels={['high']} value="max" model="modelo" onChange={vi.fn()} disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Razonamiento: Alto' }));
  expect(screen.getByRole('dialog')).toHaveFocus();
  expect(screen.getByRole('slider')).toBeDisabled();
  expect(screen.getByRole('slider')).toHaveAttribute('max', '0');
  expect(screen.getByRole('button', { name: 'Restablecer razonamiento a Alto' })).toBeDisabled();
});
