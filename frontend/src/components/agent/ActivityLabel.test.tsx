import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ActivityLabel, { ElapsedTime } from './ActivityLabel';
import { activityText, liveStatus, modelStatus, planStepText } from './statusPhrase';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('rota la frase genérica mientras el agente sigue trabajando sin herramienta', () => {
  render(<ActivityLabel text="Trabajando en ello" />);
  expect(screen.getByText('Trabajando en ello')).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(3500);
  });
  expect(screen.queryByText('Trabajando en ello')).not.toBeInTheDocument();
  expect(screen.getByText('Encargándose')).toBeInTheDocument();
});

it('deja leer una herramienta rápida antes de pasar a la siguiente', () => {
  const { rerender } = render(<ActivityLabel text="Trabajando en ello" />);
  rerender(<ActivityLabel text="Leyendo informe.xlsx" />);
  expect(screen.getByText('Leyendo informe.xlsx')).toBeInTheDocument();
  rerender(<ActivityLabel text="Ejecutando algunos comandos" />);
  expect(screen.getByText('Leyendo informe.xlsx')).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(1199);
  });
  expect(screen.getByText('Leyendo informe.xlsx')).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(screen.getByText('Ejecutando algunos comandos')).toBeInTheDocument();
});

it('mantiene fija una etiqueta concreta y deja la anterior saliendo al cambiar', () => {
  const { rerender } = render(<ActivityLabel text="Leyendo informe.xlsx" />);
  act(() => {
    vi.advanceTimersByTime(10_000);
  });
  expect(screen.getByText('Leyendo informe.xlsx')).toBeInTheDocument();
  rerender(<ActivityLabel text="Ejecutando algunos comandos" />);
  const label = screen.getByText('Ejecutando algunos comandos');
  expect(label.parentElement).toHaveAttribute('data-previous', 'Leyendo informe.xlsx');
  expect(screen.queryByText('Leyendo informe.xlsx')).not.toBeInTheDocument();
});

it('cuenta el tiempo del turno a partir de unos segundos', () => {
  const { container } = render(<ElapsedTime since={Date.now()} />);
  act(() => {
    vi.advanceTimersByTime(2000);
  });
  expect(container).toBeEmptyDOMElement();
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(screen.getByText('· 5 s')).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(screen.getByText('· 1 min 05 s')).toBeInTheDocument();
});

it('usa el paso en curso del plan en vez de una frase genérica', () => {
  const plan = (status: string) => ({
    name: 'task_plan',
    status,
    params: {
      steps: [
        { title: 'Leer el Excel', status: 'done' },
        { title: 'Revisar  los totales', status: 'in_progress' },
      ],
    },
  });
  const step = planStepText([plan('done'), { name: 'fs_read', status: 'running' }]);
  expect(step).toBe('Revisar los totales');
  expect(planStepText([plan('denied')])).toBeNull();
  expect(liveStatus('Trabajando en ello', step)).toBe('Revisar los totales');
  expect(liveStatus('Leyendo informe.xlsx', step)).toBe('Leyendo informe.xlsx');
  expect(liveStatus('Trabajando en ello', null)).toBe('Trabajando en ello');
});

it('muestra la frase que el agente escribe con status_set por encima de las genéricas', () => {
  const status = (text: string, state = 'done') => ({ name: 'status_set', status: state, params: { status: text } });
  const calls = [status('moviendo las fotos.'), { name: 'shell_run', status: 'running' }];
  expect(modelStatus(calls)).toBe('Moviendo las fotos');
  expect(modelStatus([status('Está quitando subcarpetas')])).toBe('Quitando subcarpetas');
  expect(modelStatus([status('Moviendo las fotos'), status('Otra cosa', 'denied')])).toBe('Moviendo las fotos');
  expect(modelStatus([{ name: 'fs_read', status: 'running' }])).toBeNull();
  const plan = { name: 'task_plan', status: 'done', params: { steps: [{ title: 'Revisar los totales', status: 'in_progress' }] } };
  expect(modelStatus([status('Moviendo las fotos'), plan])).toBeNull();
  expect(modelStatus([plan, status('Moviendo las fotos')])).toBe('Moviendo las fotos');
  expect(liveStatus('Ejecutando algunos comandos', 'Revisar los totales', 'Moviendo las fotos')).toBe('Moviendo las fotos');
  expect(liveStatus('Necesita tu respuesta', null, 'Moviendo las fotos')).toBe('Necesita tu respuesta');
  expect(liveStatus('Esperando un correo', null, 'Moviendo las fotos')).toBe('Esperando un correo');
});

it('nombra al Bot con el que se colabora en vez de un agente genérico', () => {
  const names = (agent: string) => (agent === 'b1' ? 'Revisor' : undefined);
  expect(activityText({ name: 'agent_delegate', params: { agent: 'b1' } }, false, names)).toBe('Consultando a Revisor');
  expect(activityText({ name: 'agent_message', params: { agent: 'b1' } }, true, names)).toBe('Escribiendo a Revisor');
  expect(activityText({ name: 'agent_delegate', params: { agent: 'otro' } }, false, names)).toBe('Consultando con otro agente');
});
