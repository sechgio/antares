import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { fallbackBoardColumns } from '../utils/statusConfig';
import TareasLoadingSkeleton from '../components/TareasLoadingSkeleton';
import EspaciosAuthSkeleton from '../components/EspaciosAuthSkeleton';

const columns = fallbackBoardColumns('project');
const counts = { todo: 2, in_progress: 1 };

it('reserva los campos del acceso mientras se comprueba la sesión', () => {
  render(<EspaciosAuthSkeleton />);
  const login = screen.getByLabelText('Cargando sesión');
  expect(login.querySelectorAll('.at-field__control')).toHaveLength(2);
  expect(login.querySelector('.at-submit')).toBeInTheDocument();
  expect(login.querySelector('input, button')).toBeNull();
});

it.each([
  ['list', 6],
  ['table', 9],
] as const)('conserva cabecera, celdas y filas conocidas en %s', (view, cells) => {
  render(<TareasLoadingSkeleton view={view} counts={counts} columns={columns} />);
  const region = screen.getByLabelText('Cargando tareas');
  expect(region.querySelector('table')?.closest('[inert]')).toBeInTheDocument();
  expect(region.querySelectorAll('thead th')).toHaveLength(cells);
  expect(region.querySelectorAll('tbody tr')).toHaveLength(3);
  expect(region.querySelectorAll('tbody td')).toHaveLength(3 * cells);
});

it('respeta las columnas visibles del proyecto y la distribución de tarjetas', () => {
  const { container, rerender } = render(<TareasLoadingSkeleton view="board" columns={columns} counts={counts} />);
  expect(container.querySelectorAll('[data-status="todo"] .animate-pulse')).toHaveLength(2);
  expect(container.querySelectorAll('[data-status="in_progress"] .animate-pulse')).toHaveLength(1);
  expect(container.querySelectorAll('[data-status="urgent"] .animate-pulse')).toHaveLength(0);
  expect(container.querySelector('[data-status="closed"]')).toBeNull();
  rerender(<TareasLoadingSkeleton view="board" columns={columns} counts={counts} showClosed />);
  expect(container.querySelector('[data-status="closed"]')).toBeInTheDocument();
});

it('reserva seis semanas en el calendario y cambia al eje de Gantt', () => {
  const { container, rerender } = render(<TareasLoadingSkeleton view="calendar" columns={columns} />);
  expect(container.querySelectorAll('.grid-rows-6 > div')).toHaveLength(42);
  rerender(<TareasLoadingSkeleton view="gantt" columns={columns} />);
  expect(container.querySelector('.grid-rows-6')).toBeNull();
  expect(container.querySelector('.gantt-scroll')).toBeInTheDocument();
  expect(screen.queryByText('Gantt vacío')).toBeNull();
});
