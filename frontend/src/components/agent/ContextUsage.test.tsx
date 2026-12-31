import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import contextPolicy from '../../../../shared/agent-context.json';
import ContextUsage, { formatCost, formatTokens } from './ContextUsage';

it('muestra el porcentaje de la ventana de contexto y el desglose en línea', () => {
  render(<ContextUsage usage={{ input: 30000, output: 2000, window: 128000 }} />);
  const summary = screen.getByRole('group', { name: 'Contexto usado' });
  expect(within(summary).getByText('25%')).toBeVisible();
  expect(within(summary).getByText('25%')).not.toHaveClass('sr-only');
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(summary).toHaveTextContent('32 k / 128 k');
  expect(summary).toHaveTextContent('Entrada30 kSalida2 k');
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  fireEvent.mouseEnter(summary);
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.mouseLeave(summary);
  expect(summary).toBeVisible();
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('calcula la ocupación con el último turno y deja el acumulado en el desglose', () => {
  render(<ContextUsage usage={{ input: 90000, output: 4000, context: 64000, window: 200000 }} contextWindow={contextPolicy.workingWindow} />);
  const summary = screen.getByRole('group', { name: 'Contexto usado' });
  expect(summary).toHaveTextContent('25%');
  expect(summary).toHaveTextContent('64 k / 256 k');
  expect(summary).toHaveTextContent('Entrada90 kSalida4 k');
  expect(summary).not.toHaveTextContent('En caché');
});

it('muestra la proporción en caché cuando el proveedor empieza a usarla', () => {
  const usage = { input: 20000, output: 1000, cached: 0, prompt: 80000, window: 200000 };
  const { rerender } = render(<ContextUsage usage={usage} />);
  expect(screen.getByRole('group', { name: 'Contexto usado' })).not.toHaveTextContent('En caché');

  rerender(<ContextUsage usage={{ ...usage, cached: 60000 }} />);
  expect(screen.getByRole('group', { name: 'Contexto usado' })).toHaveTextContent('En caché60 k · 75%');
});

it('muestra los tokens cuando faltan ventana y coste, y se oculta si no hay uso', () => {
  const { rerender } = render(<ContextUsage usage={{ input: 1500, output: 200 }} />);
  expect(screen.getByRole('group', { name: 'Contexto usado' })).toHaveTextContent('1,7 k');
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByRole('group', { name: 'Contexto usado' })).not.toHaveTextContent('Coste');
  rerender(<ContextUsage usage={null} />);
  expect(screen.queryByRole('group')).toBeNull();
});

it('muestra el coste del turno y de la sesión con la ventana real del modelo', () => {
  render(<ContextUsage usage={{
    input: 100_000, output: 10_000, context: 50_000, cost: 0.0125,
    turn: { input: 20_000, output: 1000, cost: 0.0031 }, window: 64_000, compactions: 2,
  }} />);
  const summary = screen.getByRole('group', { name: 'Contexto usado' });
  expect(summary).toHaveTextContent('78,1%');
  expect(summary).toHaveTextContent('50 k / 64 k');
  expect(summary).toHaveTextContent('Último turno20 k ent. · 1 k sal.');
  expect(summary).toHaveTextContent('Coste del turno$0,0031');
  expect(summary).toHaveTextContent('Coste de la sesión$0,0125');
  expect(summary).toHaveTextContent('Compactaciones2');
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '78');
});

it('mantiene el desglose durante la compactación y no inventa cifras si aún no hay uso', () => {
  const { rerender } = render(<ContextUsage usage={null} compacting />);
  expect(screen.getByRole('status')).toHaveTextContent('Compactando');
  expect(screen.queryByText('Entrada')).toBeNull();
  const usage = { input: 2000, output: 400, context: 900, window: 1000 };
  rerender(<ContextUsage usage={usage} thresholds={{ warn: 750, compact: 850 }} compacting />);
  expect(screen.getByRole('status')).toHaveTextContent('Compactando');
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '90');
  expect(screen.getByRole('progressbar')).toHaveAccessibleDescription('Aviso en 750 tokens. Compactación en 850 tokens.');
  expect(screen.getByText('Entrada')).toBeVisible();
  rerender(<ContextUsage usage={usage} />);
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByText('90%')).toBeVisible();
});

it('formatea tokens y coste', () => {
  expect(formatTokens(999)).toBe('999');
  expect(formatTokens(1_048_576)).toBe('1 M');
  expect(formatCost(0.0031)).toBe('$0,0031');
  expect(formatCost(1.5)).toBe('$1,50');
  expect(formatCost(0.00001)).toBe('<$0,0001');
});

it('solicita compactación y desactiva la acción mientras está en curso', () => {
  const onCompact = vi.fn();
  const { rerender } = render(<ContextUsage usage={null} onCompact={onCompact} />);
  fireEvent.click(screen.getByRole('button', { name: 'Compactar contexto' }));
  expect(onCompact).toHaveBeenCalledOnce();
  rerender(<ContextUsage usage={null} onCompact={onCompact} compacting />);
  expect(screen.getByRole('button', { name: 'Compactar contexto' })).toBeDisabled();
});

it('muestra el origen y permite cambiar y restablecer el umbral de la conversación', () => {
  const onThreshold = vi.fn();
  const thresholds = { warn: 4500, compact: 4915, min: 575, max: 5735, source: 'workspace' as const };
  const { rerender } = render(<ContextUsage usage={null} thresholds={thresholds} onThreshold={onThreshold} />);
  expect(screen.getByText(/Espacio de trabajo/)).toBeVisible();
  expect(screen.queryByRole('spinbutton')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Editar umbral/ }));
  const input = screen.getByRole('spinbutton', { name: /Umbral/ });
  expect(input).toHaveFocus();
  expect(input).toHaveValue(4915);
  fireEvent.change(input, { target: { value: '6000' } });
  expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onThreshold).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toBeVisible();
  fireEvent.change(input, { target: { value: '4000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  expect(onThreshold).toHaveBeenCalledWith(4000);
  rerender(<ContextUsage usage={null} thresholds={{ ...thresholds, compact: 4000, source: 'session' }} onThreshold={onThreshold} />);
  expect(screen.getByText(/Esta conversación/)).toBeVisible();
  expect(screen.getByRole('button', { name: /Editar umbral/ })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: /Editar umbral/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Restablecer' }));
  expect(onThreshold).toHaveBeenCalledWith(null);
});

it('permite cancelar una edición y guardar otra con Intro sin duplicar el valor', () => {
  const change = vi.fn();
  render(<ContextUsage usage={null} thresholds={{ warn: 65000, compact: 76800, min: 500, max: 90000 }} onThreshold={change} />);
  const edit = () => screen.getByRole('button', { name: /Editar umbral/ });
  expect(edit()).toHaveTextContent('76.800 tokens');
  for (const method of ['Escape', 'Cancelar']) {
    fireEvent.click(edit());
    const input = screen.getByRole('spinbutton');
    expect(input).toHaveValue(76800);
    expect(screen.queryByText(/76.800 tokens/)).toBeNull();
    fireEvent.change(input, { target: { value: '65000' } });
    if (method === 'Escape') fireEvent.keyDown(input, { key: 'Escape' });
    else fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(edit()).toHaveFocus();
    expect(change).not.toHaveBeenCalled();
  }
  fireEvent.click(edit());
  const input = screen.getByRole('spinbutton');
  fireEvent.change(input, { target: { value: '64000' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(change).toHaveBeenCalledExactlyOnceWith(64000);
});
