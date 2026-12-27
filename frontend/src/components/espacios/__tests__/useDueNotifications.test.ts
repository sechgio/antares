import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { subscribeDueNotifications as subscribeDueEvents } from '../api/realtime';

type DueChange = Parameters<Parameters<typeof subscribeDueEvents>[0]>[0];
type DueListener = (payload?: DueChange) => void;

const fetchDueSoonTareas = vi.fn();
const subscribeDueNotifications = vi.fn<(onChange: DueListener) => { id: string }>();
const unsubscribeEspaciosSync = vi.fn();

vi.mock('../api/espaciosApi', () => ({
  fetchDueSoonTareas: (...args: unknown[]) => fetchDueSoonTareas(...args),
}));

vi.mock('../api/realtime', () => ({
  subscribeDueNotifications: (onChange: DueListener) => subscribeDueNotifications(onChange),
  unsubscribeEspaciosSync: (...args: unknown[]) => unsubscribeEspaciosSync(...args),
}));

vi.mock('../../../lib/supabase', () => ({
  supabase: {},
}));

import { useDueNotifications } from '../hooks/useDueNotifications';
import { emitDueNotificationsInvalidate } from '../utils/dueNotificationsBus';

describe('useDueNotifications', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 8, 12));
    vi.clearAllMocks();
    fetchDueSoonTareas.mockResolvedValue([
      {
        id: 't1',
        title: 'Urgente',
        due_date: '2026-07-09',
        status: 'todo',
        proyecto_id: 'p1',
        proyecto_name: 'Obra',
        espacio_id: 'e1',
        espacio_name: 'Espacio',
      },
    ]);
    subscribeDueNotifications.mockReturnValue({ id: 'ch-due' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads and sorts open tasks by due date and subscribes to realtime', async () => {
    fetchDueSoonTareas.mockResolvedValueOnce([
      { id: 'soon', title: 'En dos días', due_date: '2026-07-10', status: 'urgent' },
      { id: 'closed', title: 'Cerrada', due_date: '2026-07-04', status: 'closed' },
      { id: 'today', title: 'Reabierta', due_date: '2026-07-08', status: 'done', status_is_done: false },
      { id: 'later', title: 'Más adelante', due_date: '2026-07-20', status: 'todo' },
      { id: 'done', title: 'Hecha', due_date: '2026-07-05', status: 'done' },
      { id: 'overdue', title: 'Vencida', due_date: '2026-07-05', status: 'todo' },
      { id: 'custom', title: 'Entregada', due_date: '2026-07-08', status: 'entregada', status_is_done: true },
      { id: 'undated', title: 'Sin fecha', due_date: null, status: 'todo' },
    ].map((row) => ({ proyecto_id: 'p1', ...row })));
    const { result } = renderHook(() => useDueNotifications(true));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchDueSoonTareas).toHaveBeenCalledExactlyOnceWith('2026-07-11', undefined);
    expect(subscribeDueNotifications).toHaveBeenCalledTimes(1);
    expect(result.current.count).toBe(3);
    expect(result.current.items.map(({ id, title, urgency, daysUntil }) => ({ id, title, urgency, daysUntil }))).toEqual([
      { id: 'overdue', title: 'Vencida', urgency: 'overdue', daysUntil: -3 },
      { id: 'today', title: 'Reabierta', urgency: 'today', daysUntil: 0 },
      { id: 'soon', title: 'En dos días', urgency: 'soon', daysUntil: 2 },
    ]);
  });

  it('refreshes relevant realtime changes and coalesces bursts', async () => {
    renderHook(() => useDueNotifications(true));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const [[onChange]] = subscribeDueNotifications.mock.calls;
    const flushDebounce = () => act(async () => { await vi.advanceTimersByTimeAsync(350); });

    act(() => onChange({ eventType: 'UPDATE', table: 'tareas', new: { id: 't9', due_date: null }, old: {} }));
    await flushDebounce();
    expect(fetchDueSoonTareas).toHaveBeenCalledTimes(1);

    const dueChange: DueChange = { eventType: 'UPDATE', table: 'tareas', new: { id: 't9', due_date: '2026-07-09' }, old: {} };
    act(() => {
      onChange(dueChange);
      onChange(dueChange);
      onChange(dueChange);
    });
    expect(fetchDueSoonTareas).toHaveBeenCalledTimes(1);
    await flushDebounce();
    expect(fetchDueSoonTareas).toHaveBeenCalledTimes(2);

    const changes: Array<DueChange | undefined> = [
      { eventType: 'UPDATE', table: 'tareas', new: { id: 't1', due_date: null, status: 'done' }, old: {} },
      { eventType: 'DELETE', table: 'tareas', new: {}, old: { id: 't9' } },
      { eventType: 'UPDATE', table: 'board_columns', new: { id: 'c1', is_done: false }, old: {} },
      undefined,
    ];
    for (const [index, change] of changes.entries()) {
      act(() => onChange(change));
      await flushDebounce();
      expect(fetchDueSoonTareas, `Refresh for ${JSON.stringify(change) ?? 'missing payload'}`).toHaveBeenCalledTimes(3 + index);
    }
  });

  it('refetches on local invalidate (same-window Espacios mutations)', async () => {
    renderHook(() => useDueNotifications(true));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const callsAfterMount = fetchDueSoonTareas.mock.calls.length;

    act(() => {
      emitDueNotificationsInvalidate();
    });

    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchDueSoonTareas.mock.calls.length).toBe(callsAfterMount + 1);
  });

  it('descarta el fetch en vuelo y limpia cuando se deshabilita', async () => {
    let resolveRows: ((rows: unknown[]) => void) | null = null;
    fetchDueSoonTareas.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRows = resolve;
        }),
    );

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useDueNotifications(enabled),
      { initialProps: { enabled: true } },
    );

    await act(async () => {
      await Promise.resolve();
    });

    rerender({ enabled: false });

    await act(async () => {
      resolveRows?.([
        {
          id: 't1',
          title: 'De la cuenta anterior',
          due_date: '2026-07-09',
          status: 'todo',
          proyecto_id: 'p1',
          proyecto_name: 'Obra',
          espacio_id: 'e1',
          espacio_name: 'Espacio',
        },
      ]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.items).toEqual([]);
    expect(result.current.loading).toBe(false);
  });

  it('unsubscribes on unmount', async () => {
    const channel = { id: 'ch-due' };
    subscribeDueNotifications.mockReturnValue(channel);

    const { unmount } = renderHook(() => useDueNotifications(true));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    unmount();
    expect(unsubscribeEspaciosSync).toHaveBeenCalledWith(channel);
  });

  it('filters personal notifications and discards a response from the previous scope', async () => {
    let resolveTeam: ((rows: unknown[]) => void) | undefined;
    fetchDueSoonTareas.mockImplementationOnce(() => new Promise((resolve) => { resolveTeam = resolve; }));
    const { result, rerender } = renderHook(
      ({ assigneeId }: { assigneeId: string | undefined }) => useDueNotifications(true, assigneeId, 'u1'),
      { initialProps: { assigneeId: undefined as string | undefined } },
    );
    rerender({ assigneeId: 'u1' });
    await act(async () => { await Promise.resolve(); });
    expect(fetchDueSoonTareas).toHaveBeenLastCalledWith(expect.any(String), 'u1');
    await act(async () => {
      resolveTeam?.([{ id: 'team', title: 'Otra persona', due_date: '2026-07-09', status: 'todo', proyecto_id: 'p1' }]);
      await Promise.resolve();
    });
    expect(result.current.items.map((item) => item.id)).toEqual(['t1']);
  });

  it('clears the previous account items while a replacement session loads', async () => {
    const { result, rerender } = renderHook(
      ({ userId }) => useDueNotifications(true, undefined, userId),
      { initialProps: { userId: 'u1' } },
    );
    await act(async () => { await Promise.resolve(); });
    expect(result.current.count).toBe(1);
    let resolvePrevious: ((rows: unknown[]) => void) | undefined;
    fetchDueSoonTareas.mockImplementationOnce(() => new Promise((resolve) => { resolvePrevious = resolve; }));
    act(() => { void result.current.refresh(); });
    fetchDueSoonTareas.mockImplementationOnce(() => new Promise(() => {}));
    rerender({ userId: 'u2' });
    expect(result.current.items).toEqual([]);
    expect(result.current.loading).toBe(true);
    await act(async () => {
      resolvePrevious?.([{ id: 'old', title: 'Cuenta anterior', due_date: '2026-07-09', status: 'todo', proyecto_id: 'p1' }]);
      await Promise.resolve();
    });
    expect(result.current.items).toEqual([]);
  });
});
