import { afterEach, beforeEach, vi } from 'vitest';

export function setupAnimationFrames() {
  let pending: Map<number, FrameRequestCallback>;

  beforeEach(() => {
    pending = new Map();
    let nextId = 1;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextId++;
      pending.set(id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      pending.delete(id);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  return {
    get size() {
      return pending.size;
    },
    tick(now = 16.7) {
      const queued = [...pending.values()];
      pending.clear();
      queued.forEach((callback) => callback(now));
    },
  };
}
