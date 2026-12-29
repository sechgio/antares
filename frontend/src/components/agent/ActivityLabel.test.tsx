import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ActivityLabel, { ElapsedTime } from './ActivityLabel';
import { activityText, liveStatus, modelStatus } from './statusPhrase';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('conserva la frase genérica mientras no cambia la actividad', () => {
  render(<ActivityLabel text="Trabajando en ello" />);
  expect(screen.getByText('Trabajando en ello')).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(10_500);
  });
  expect(screen.getByText('Trabajando en ello')).toBeVisible();
});

it('deja leer una herramienta rápida antes de pasar a la siguiente', () => {
  const { rerender } = render(<ActivityLabel text="Trabajando en ello" />);
  rerender(<ActivityLabel text="Leyendo informe.xlsx" />);
  expect(screen.getByText('Leyendo informe.xlsx')).toBeInTheDocument();
  rerender(<ActivityLabel text="Ejecutando algunos comandos" />);
  expect(screen.getByText('Leyendo informe.xlsx')).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(799);
  });
  expect(screen.getByText('Leyendo informe.xlsx')).toBeInTheDocument();
  rerender(<ActivityLabel text="Contrastando los importes" />);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(screen.getByText('Contrastando los importes')).toBeInTheDocument();
  rerender(<ActivityLabel text="Necesita tu respuesta" />);
  expect(screen.getByText('Necesita tu respuesta')).toBeVisible();
  rerender(<ActivityLabel text="Revisando los totales" />);
  expect(screen.getByText('Revisando los totales')).toBeVisible();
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

it('muestra la frase que el agente escribe con status_set por encima de las genéricas', () => {
  const status = (text: string, state = 'done') => ({ name: 'status_set', status: state, params: { status: text } });
  const calls = [status('moviendo las fotos.'), { name: 'shell_run', status: 'running' }];
  expect(modelStatus(calls)).toBe('Moviendo las fotos');
  expect(modelStatus([status('Está quitando subcarpetas')])).toBe('Quitando subcarpetas');
  expect(modelStatus([status(' «is checking   invoices» ')])).toBe('Checking invoices');
  expect(modelStatus([status('A'.repeat(58) + '👩‍💻 y más')])).toBe('A'.repeat(58) + '…');
  expect(modelStatus([status('Moviendo las fotos'), status('Otra cosa', 'denied')])).toBe('Moviendo las fotos');
  expect(modelStatus([{ name: 'fs_read', status: 'running' }])).toBeNull();
  const plan = { name: 'task_plan', status: 'done', params: { steps: [{ title: 'Revisar los totales', status: 'in_progress' }] } };
  expect(modelStatus([status('Moviendo las fotos'), plan])).toBeNull();
  expect(modelStatus([plan, status('Moviendo las fotos')])).toBe('Moviendo las fotos');
  expect(liveStatus('Ejecutando algunos comandos', 'Moviendo las fotos')).toBe('Moviendo las fotos');
  expect(liveStatus('Necesita tu respuesta', 'Moviendo las fotos')).toBe('Necesita tu respuesta');
  expect(liveStatus('Esperando un correo', 'Moviendo las fotos')).toBe('Esperando un correo');
});

it('usa el tipo de archivo o el servicio sin revelar rutas, consultas ni destinatarios', () => {
  const read = (path: string) => activityText({ name: 'fs_read', params: { path } }, true);
  expect(read('privado/ventas.XLSX')).toBe('Leyendo la hoja de cálculo');
  expect(read('privado/contrato.pdf')).toBe('Leyendo el PDF');
  expect(read('privado/notas.txt')).toBe('Leyendo el archivo');
  expect(activityText({ name: 'file_read', params: { path: 'contrato.pdf' } }, true)).toBe('Leyendo el PDF');
  expect(activityText({ name: 'file_read', params: { reconcile: [{}, {}] } }, true)).toBe('Comparando las hojas de cálculo');
  expect(activityText({ name: 'page_create', params: { artifact_id: 'a' } }, true)).toBe('Actualizando la página');
  expect(activityText({ name: 'gmail_search', params: { query: 'privado' } }, true)).toBe('Buscando en Gmail');
  expect(activityText({ name: 'mail_draft', params: { to: 'privado' } }, true)).toBe('Preparando el correo');
});

it('nombra al Bot con el que se colabora en vez de un agente genérico', () => {
  const names = (agent: string) => (agent === 'b1' ? 'Revisor' : undefined);
  expect(activityText({ name: 'agent_delegate', params: { agent: 'b1' } }, false, names)).toBe('Consultando a Revisor');
  expect(activityText({ name: 'agent_message', params: { agent: 'b1' } }, true, names)).toBe('Escribiendo a Revisor');
  expect(activityText({ name: 'agent_delegate', params: { agent: 'otro' } }, false, names)).toBe('Consultando con otro agente');
});
