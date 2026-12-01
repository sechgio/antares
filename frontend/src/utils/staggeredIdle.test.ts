import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runStaggeredIdle } from './staggeredIdle';

describe('runStaggeredIdle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('runs every task once in order', () => {
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => {
      cb();
      return 1;
    });
    const order: string[] = [];
    runStaggeredIdle(
      ['a', 'b', 'c'].map((name) => () => order.push(name)),
      100,
    );
    vi.advanceTimersByTime(150);
    expect(order).toEqual(['a', 'b', 'c']);
  });

  it('does not start before the initial delay and stops after cancel', () => {
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => {
      cb();
      return 1;
    });
    const order: string[] = [];
    const cancel = runStaggeredIdle(
      ['a', 'b'].map((name) => () => order.push(name)),
      100,
    );
    vi.advanceTimersByTime(50);
    expect(order).toEqual([]);
    cancel();
    vi.advanceTimersByTime(200);
    expect(order).toEqual([]);
  });

  it('falls back to setTimeout when requestIdleCallback is missing', () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    const order: string[] = [];
    runStaggeredIdle(
      ['a', 'b'].map((name) => () => order.push(name)),
      100,
    );
    vi.advanceTimersByTime(100);
    expect(order).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(order).toEqual(['a', 'b']);
  });
});
