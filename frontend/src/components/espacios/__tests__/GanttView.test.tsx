import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GanttView from '../components/views/GanttView';
import type { Tarea } from '../types';

function makeTarea(partial: Partial<Tarea> & Pick<Tarea, 'id' | 'title'>): Tarea {
  return {
    proyecto_id: 'p1',
    description: null,
    status: 'todo',
    assignee_id: null,
    start_date: null,
    due_date: null,
    sort_order: 0,
    created_by: null,
    created_at: '2026-07-01T12:00:00.000Z',
    updated_at: '2026-07-01T12:00:00.000Z',
    ...partial,
  };
}

function dragByDays(target: Element, days: number) {
  const startX = 1000;
  const endX = startX + 72 * days;
  fireEvent.pointerDown(target, { clientX: startX, pointerId: 1 });
  fireEvent.pointerMove(target, { clientX: endX, pointerId: 1 });
  fireEvent.pointerUp(target, { clientX: endX, pointerId: 1 });
}

describe('GanttView', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 8, 12));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shows empty state with create action', () => {
    const onAddTask = vi.fn();
    render(<GanttView tareas={[]} onDatesChange={vi.fn()} onAddTask={onAddTask} />);
    expect(screen.getByText('Gantt vacío')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Nueva tarea' }));
    expect(onAddTask).toHaveBeenCalled();
  });

  it('observes the chart viewport once tasks appear after an empty state', () => {
    const observe = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe;
        disconnect = vi.fn();
      },
    );
    try {
      const { rerender, container } = render(<GanttView tareas={[]} onDatesChange={vi.fn()} />);
      expect(observe).not.toHaveBeenCalled();

      rerender(
        <GanttView
          tareas={[makeTarea({ id: 't1', title: 'Tarea 1', start_date: '2026-07-05', due_date: '2026-07-05' })]}
          onDatesChange={vi.fn()}
        />,
      );
      expect(observe).toHaveBeenCalledWith(container.querySelector('.gantt-scroll'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reuses lanes for non-overlapping tasks and opens, moves, or creates tasks from the chart', () => {
    const onDatesChange = vi.fn();
    const onAddTaskOnDate = vi.fn();
    const onEditTask = vi.fn();
    const tareas = [
      ['A', '2026-07-01', '2026-07-02'],
      ['B', '2026-07-04', '2026-07-05'],
      ['C', '2026-07-05', '2026-07-05'],
      ['D', '2026-07-05', '2026-07-05'],
      ['E', '2026-07-06', '2026-07-07'],
      ['F', '2026-07-04', '2026-07-06'],
    ].map(([id, start_date, due_date]) => makeTarea({ id, title: 'Tarea ' + id, start_date, due_date }));

    render(
      <GanttView
        tareas={tareas}
        onDatesChange={onDatesChange}
        onAddTaskOnDate={onAddTaskOnDate}
        onEditTask={onEditTask}
      />,
    );

    const bar = (id: string) => screen.getByRole('button', { name: new RegExp('^Tarea ' + id + ',') });
    const top = (id: string) => parseFloat(bar(id).style.top);
    expect(top('B')).toBe(top('A'));
    expect(top('E')).toBe(top('A'));
    const occupiedLanes = ['B', 'F', 'C', 'D'].map(top);
    expect(new Set(occupiedLanes).size).toBe(4);
    expect(occupiedLanes).toEqual([...occupiedLanes].sort((left, right) => left - right));

    fireEvent.click(screen.getByRole('button', { name: /Crear tarea el 2026-07-08/i }));
    expect(onAddTaskOnDate).toHaveBeenCalledWith('2026-07-08');

    fireEvent.pointerDown(bar('B'), { clientX: 100, pointerId: 1 });
    fireEvent.pointerUp(bar('B'), { clientX: 100, pointerId: 1 });
    expect(onEditTask).toHaveBeenCalledWith(expect.objectContaining({ id: 'B' }));
    expect(onDatesChange).not.toHaveBeenCalled();
    dragByDays(bar('B'), 2);
    expect(onDatesChange).toHaveBeenCalledExactlyOnceWith('B', '2026-07-06', '2026-07-07');
  });

  it('extends a single-day task and cannot drag the end earlier than the start', () => {
    const onDatesChange = vi.fn();
    const tareas = [
      makeTarea({
        id: 't1',
        title: 'Tarea resize',
        start_date: '2026-07-05',
        due_date: '2026-07-05',
        status: 'todo',
      }),
    ];

    const { rerender } = render(<GanttView tareas={tareas} onDatesChange={onDatesChange} />);
    const endHandle = () => screen.getByLabelText('Redimensionar fin de Tarea resize');
    dragByDays(endHandle(), 3);

    rerender(<GanttView tareas={[{ ...tareas[0], due_date: '2026-07-08' }]} onDatesChange={onDatesChange} />);
    dragByDays(endHandle(), -10);
    expect(onDatesChange.mock.calls).toEqual([
      ['t1', '2026-07-05', '2026-07-08'],
      ['t1', '2026-07-05', '2026-07-05'],
    ]);
  });

  it('resizes the start date and cannot move it past the end date', () => {
    const onDatesChange = vi.fn();
    const tareas = [
      makeTarea({
        id: 't1',
        title: 'Tarea start',
        start_date: '2026-07-05',
        due_date: '2026-07-08',
        status: 'todo',
      }),
    ];

    render(<GanttView tareas={tareas} onDatesChange={onDatesChange} />);

    const startHandle = screen.getByLabelText(/Redimensionar inicio de Tarea start/i);
    dragByDays(startHandle, 1);
    dragByDays(startHandle, 10);

    expect(onDatesChange.mock.calls).toEqual([
      ['t1', '2026-07-06', '2026-07-08'],
      ['t1', '2026-07-08', '2026-07-08'],
    ]);
  });

  it('shows title outside the bar for single-day and multi-day tasks', () => {
    const tareas = [
      makeTarea({
        id: 't1',
        title: 'VOLANTEO 22-07-26',
        start_date: '2026-07-05',
        due_date: '2026-07-05',
        status: 'in_progress',
      }),
      makeTarea({
        id: 't2',
        title: 'Tarea multi dia larga',
        start_date: '2026-07-06',
        due_date: '2026-07-12',
        status: 'todo',
      }),
    ];

    render(<GanttView tareas={tareas} onDatesChange={vi.fn()} />);

    for (const name of ['VOLANTEO 22-07-26', 'Tarea multi dia larga']) {
      const title = screen.getByText(name);
      expect(title.closest('[data-gantt-bar]')).toBeNull();
    }
    expect(screen.getByLabelText(/Redimensionar fin de VOLANTEO/i).closest('[data-gantt-bar]')).toBeTruthy();
  });

  it('zooms with Ctrl + wheel over the chart', () => {
    const tareas = [
      makeTarea({
        id: 't1',
        title: 'Tarea zoom',
        start_date: '2026-07-05',
        due_date: '2026-07-05',
      }),
    ];

    const { container } = render(<GanttView tareas={tareas} onDatesChange={vi.fn()} />);
    const scroll = container.querySelector('.gantt-scroll')!;
    expect(scroll).toBeTruthy();
    const dayHeadWidth = () =>
      (container.querySelector('.gantt-day-head') as HTMLElement | null)!.style.width;

    expect(dayHeadWidth()).toBe('72px');
    fireEvent.wheel(scroll, { deltaY: 120, ctrlKey: true });
    expect(dayHeadWidth()).toBe('60px');
    fireEvent.wheel(scroll, { deltaY: -120, ctrlKey: true });
    expect(dayHeadWidth()).toBe('72px');
  });

  it('switches Día / Semana / Mes presets to distinct column widths and spans', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const tareas = [
      makeTarea({
        id: 't1',
        title: 'Tarea escala',
        start_date: '2026-07-05',
        due_date: '2026-07-08',
      }),
    ];

    const { container } = render(<GanttView tareas={tareas} onDatesChange={vi.fn()} />);

    const dayHeadWidth = () => {
      const head = container.querySelector('.gantt-day-head') as HTMLElement | null;
      expect(head).toBeTruthy();
      return head!.style.width;
    };
    const dayCount = () => container.querySelectorAll('.gantt-day-head').length;

    expect(screen.getByRole('button', { name: 'Día' })).toHaveAttribute('aria-pressed', 'true');
    expect(dayHeadWidth()).toBe('72px');
    const daySpan = dayCount();
    expect(daySpan).toBeGreaterThanOrEqual(21);

    fireEvent.click(screen.getByRole('button', { name: 'Semana' }));
    expect(screen.getByRole('button', { name: 'Semana' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Día' })).toHaveAttribute('aria-pressed', 'false');
    expect(dayHeadWidth()).toBe('44px');
    const weekSpan = dayCount();
    expect(weekSpan).toBeGreaterThanOrEqual(56);
    expect(weekSpan).toBeGreaterThan(daySpan);

    fireEvent.click(screen.getByRole('button', { name: 'Mes' }));
    expect(screen.getByRole('button', { name: 'Mes' })).toHaveAttribute('aria-pressed', 'true');
    expect(dayHeadWidth()).toBe('26px');
    const monthSpan = dayCount();
    expect(monthSpan).toBeGreaterThanOrEqual(120);
    expect(monthSpan).toBeGreaterThan(weekSpan);

    const chart = container.querySelector('.gantt-scroll')!;
    Object.defineProperty(chart, 'clientWidth', { configurable: true, value: 4000 });
    fireEvent(window, new Event('resize'));
    expect(dayCount()).toBeGreaterThanOrEqual(Math.ceil(4000 / 26) + 2);

    Object.defineProperty(chart, 'clientWidth', { configurable: true, value: 0 });
    fireEvent(window, new Event('resize'));
    fireEvent.click(screen.getByRole('button', { name: 'Día' }));
    expect(dayHeadWidth()).toBe('72px');
    expect(dayCount()).toBe(daySpan);
  }, 20_000);
});
