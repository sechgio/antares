import { describe, expect, it } from 'vitest';
import type { BoardColumn, Tarea } from '../types';
import { toLocalDateString } from '../utils/dates';
import {
  buildDays,
  buildGanttBars,
  buildWeekGroups,
  computeVisibleRange,
  isTaskOverdue,
  resolveTaskRange,
} from '../utils/ganttLayout';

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

describe('resolveTaskRange', () => {
  it('uses start and due when both set', () => {
    const t = makeTarea({
      id: '1',
      title: 'A',
      start_date: '2026-07-05',
      due_date: '2026-07-08',
    });
    expect(resolveTaskRange(t)).toEqual({ start: '2026-07-05', end: '2026-07-08' });
  });

  it('falls back to due_date for both ends', () => {
    const t = makeTarea({ id: '1', title: 'A', due_date: '2026-07-10' });
    expect(resolveTaskRange(t)).toEqual({ start: '2026-07-10', end: '2026-07-10' });
  });

  it('swaps inverted ranges', () => {
    const t = makeTarea({
      id: '1',
      title: 'A',
      start_date: '2026-07-10',
      due_date: '2026-07-05',
    });
    expect(resolveTaskRange(t)).toEqual({ start: '2026-07-10', end: '2026-07-10' });
  });

  it('uses a finite local range when timestamps from storage are invalid', () => {
    const today = '2026-07-08';
    const task = makeTarea({
      id: 'invalid',
      title: 'Sin fecha válida',
      created_at: 'not-a-date',
      start_date: '2026-99-08',
      due_date: '2026-02-31',
    });
    const bars = buildGanttBars([task], today);
    expect(bars[0]).toMatchObject({ start: today, end: today, durationDays: 1, overdue: false });
    const range = computeVisibleRange(bars, today);
    expect(buildDays(range.start, range.end, today)).toHaveLength(21);
  });

  it('anchors undated tasks on the local creation day, not UTC', () => {
    const t = makeTarea({ id: '1', title: 'A', created_at: '2026-07-02T02:00:00.000Z' });
    const expected = toLocalDateString(new Date('2026-07-02T02:00:00.000Z'));
    expect(resolveTaskRange(t)).toEqual({ start: expected, end: expected });
  });
});

describe('isTaskOverdue', () => {
  const today = '2026-07-08';
  const customDoneColumn: BoardColumn = {
    id: 'c1',
    proyecto_id: 'p1',
    key: 'completada',
    name: 'Completada',
    color: '#0F9D58',
    sort_order: 0,
    is_done: true,
    is_system: false,
    created_at: '',
    updated_at: '',
  };

  it('marks open past-due tasks as overdue', () => {
    const t = makeTarea({ id: '1', title: 'A', due_date: '2026-07-01', status: 'todo' });
    expect(isTaskOverdue(t, today)).toBe(true);
  });

  it('does not mark builtin done/closed as overdue', () => {
    expect(
      isTaskOverdue(makeTarea({ id: '1', title: 'A', due_date: '2026-07-01', status: 'done' }), today),
    ).toBe(false);
    expect(
      isTaskOverdue(makeTarea({ id: '2', title: 'B', due_date: '2026-07-01', status: 'closed' }), today),
    ).toBe(false);
  });

  it('respects custom is_done columns', () => {
    const t = makeTarea({ id: '1', title: 'A', due_date: '2026-07-01', status: 'completada' });
    expect(isTaskOverdue(t, today, [customDoneColumn])).toBe(false);
    expect(isTaskOverdue(t, today, [])).toBe(true);
  });
});

describe('buildDays / buildWeekGroups', () => {
  it('marks weekends and today', () => {
    const days = buildDays('2026-07-04', '2026-07-08', '2026-07-08');
    expect(days).toHaveLength(5);
    expect(days[0].isWeekend).toBe(true);
    expect(days[1].isWeekend).toBe(true);
    expect(days[4].isToday).toBe(true);
  });

  it('groups days into weeks', () => {
    const days = buildDays('2026-07-05', '2026-07-12', '2026-07-08');
    const weeks = buildWeekGroups(days);
    expect(weeks.length).toBeGreaterThanOrEqual(1);
    expect(weeks.reduce((n, w) => n + w.span, 0)).toBe(days.length);
  });
});

describe('computeVisibleRange', () => {
  it('includes today and pads around tasks', () => {
    const bars = buildGanttBars(
      [makeTarea({ id: '1', title: 'A', start_date: '2026-07-10', due_date: '2026-07-12' })],
      '2026-07-08',
    );
    const range = computeVisibleRange(bars, '2026-07-08', 7, 21);
    expect(range.start <= '2026-07-08').toBe(true);
    expect(range.end >= '2026-07-12').toBe(true);
  });
});
