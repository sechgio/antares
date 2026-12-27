import { describe, expect, it } from 'vitest';
import {
  collectDueNotifications,
  isDoneLikeStatus,
} from '../utils/dueNotifications';

describe('isDoneLikeStatus', () => {
  it('treats custom status as finished when marked is_done', () => {
    expect(isDoneLikeStatus('completada', { doneKeys: new Set(['completada', 'done', 'closed']) })).toBe(
      true,
    );
    expect(isDoneLikeStatus('completada')).toBe(false);
  });
});

describe('collectDueNotifications', () => {
  const today = '2026-07-08';

  it('excludes custom is_done statuses when doneKeys provided', () => {
    const items = collectDueNotifications(
      [
        {
          id: '1',
          title: 'Custom done',
          due_date: '2026-07-05',
          status: 'completada',
          proyecto_id: 'p1',
        },
        {
          id: '2',
          title: 'Open',
          due_date: '2026-07-05',
          status: 'todo',
          proyecto_id: 'p1',
        },
      ],
      { today, soonDays: 3, doneKeys: new Set(['completada', 'done', 'closed']) },
    );
    expect(items.map((i) => i.id)).toEqual(['2']);
  });
});
