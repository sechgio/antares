import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MyTasksView from '../components/MyTasksView';
import { DEFAULT_MY_TASKS_FILTERS, type MyTask } from '../types';

const task = (patch: Partial<MyTask> = {}): MyTask => ({
  id: 'task-1', proyecto_id: 'project-1', title: 'Revisar informe', description: null,
  status: 'review', status_name: 'En revisión', status_is_done: false, priority: 'high',
  assignee_id: 'user-1', start_date: null, due_date: '2026-09-15', sort_order: 0,
  created_by: 'user-1', created_at: '', updated_at: '', proyecto_name: 'Sedapal Norte',
  espacio_id: 'space-1', espacio_name: 'Informes', ...patch,
});

const baseProps = {
  tasks: [task()], origins: [task()], filters: DEFAULT_MY_TASKS_FILTERS,
  loading: false, loadingMore: false, error: null, hasMore: false, hasAssignments: true,
  today: '2026-09-15', onFiltersChange: vi.fn(), onRetry: vi.fn(), onLoadMore: vi.fn(), onOpenTask: vi.fn(),
};

describe('MyTasksView', () => {
  it('groups tasks by due date and completion and opens the selected task with its project context', () => {
    const today = task({ due_date: '2026-09-14' });
    const tasks = [
      task({ id: 'overdue', title: 'Tarea vencida', due_date: '2026-09-13', priority: 'normal' }),
      today,
      task({ id: 'week', title: 'Tarea del domingo', due_date: '2026-09-20' }),
      task({ id: 'later', title: 'Tarea del lunes', due_date: '2026-09-21' }),
      task({ id: 'none', title: 'Tarea sin fecha', due_date: null }),
      task({
        id: 'done', title: 'Tarea aprobada', due_date: '2026-09-01',
        status: 'approved', status_name: 'Aprobada', status_is_done: true, priority: 'urgent',
      }),
    ];
    const onOpenTask = vi.fn();
    render(<MyTasksView {...baseProps} tasks={tasks} today="2026-09-14" onOpenTask={onOpenTask} />);

    expect(screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)).toEqual([
      'Atrasadas', 'Hoy', 'Esta semana', 'Más adelante', 'Sin fecha', 'Completadas',
    ]);
    const group = (name: string) => within(screen.getByRole('region', { name }));
    expect(group('Atrasadas').getAllByRole('button')).toHaveLength(1);
    expect(group('Atrasadas').getByRole('button', { name: 'Abrir Tarea vencida' })).toHaveTextContent('En revisión · Normal');
    expect(group('Esta semana').getByRole('button', { name: 'Abrir Tarea del domingo' })).toBeInTheDocument();
    expect(group('Más adelante').getByRole('button', { name: 'Abrir Tarea del lunes' })).toBeInTheDocument();
    expect(group('Sin fecha').getByRole('button', { name: 'Abrir Tarea sin fecha' })).toBeInTheDocument();
    expect(group('Completadas').getByRole('button', { name: 'Abrir Tarea aprobada' })).toHaveTextContent('Aprobada · Urgente');

    const selected = group('Hoy').getByRole('button', { name: 'Abrir Revisar informe' });
    expect(selected).toHaveTextContent('En revisión · Alta · Hoy');
    expect(selected).toHaveTextContent('Proyecto: Sedapal Norte');
    expect(selected).toHaveTextContent('Espacio: Informes');
    fireEvent.click(selected);
    expect(onOpenTask).toHaveBeenCalledExactlyOnceWith(today);
  });

  it('distinguishes no assignments from no filter matches', () => {
    const { rerender } = render(<MyTasksView {...baseProps} tasks={[]} origins={[]} hasAssignments={false} />);
    expect(screen.getByText('No tienes tareas asignadas')).toBeInTheDocument();
    rerender(<MyTasksView {...baseProps} tasks={[]} hasAssignments />);
    expect(screen.getByText('Ninguna tarea coincide con los filtros')).toBeInTheDocument();
  });

  it('renders an error with retry independently of the project view', () => {
    const onRetry = vi.fn();
    render(<MyTasksView {...baseProps} tasks={[]} error="Sin conexión" onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Sin conexión');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalled();
  });
});
