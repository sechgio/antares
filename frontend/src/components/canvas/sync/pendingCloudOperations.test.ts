import { afterEach, expect, it, vi } from 'vitest';
import { clearPendingCanvasPush, pendingCanvasPushes, recordPendingCanvasPush } from './pendingCloudOperations';
import { subscribeCanvasPushHealth } from './pushHealth';

const key = 'antares:canvas:pending-pushes';
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
});

it.each(['{', '{}', '[{"id":"previous"},null]', '[{"id":"x","options":{"forceResurrect":"no"}}]'])(
  'does not rewrite a malformed pending queue (%#)',
  (raw) => {
    localStorage.setItem(key, raw);
    expect(() => recordPendingCanvasPush({ id: 'new' })).toThrow(/formato inválido/);
    expect(() => clearPendingCanvasPush('previous')).toThrow(/formato inválido/);
    expect(localStorage.getItem(key)).toBe(raw);
  },
);

it('reports rejected writes and can retry and clear the same document', () => {
  const health = vi.fn();
  const off = subscribeCanvasPushHealth(health);
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  try {
    expect(() => recordPendingCanvasPush({ id: 'doc' })).toThrow(/guardar la cola/);
    expect(health).toHaveBeenLastCalledWith(true);
  } finally {
    write.mockRestore();
    off();
  }
  recordPendingCanvasPush({ id: 'doc' });
  expect(pendingCanvasPushes()).toEqual([{ id: 'doc' }]);
  clearPendingCanvasPush('doc');
  expect(pendingCanvasPushes()).toEqual([]);
});
