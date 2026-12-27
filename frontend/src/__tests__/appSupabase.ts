import { vi } from 'vitest';

export function createAppSupabase() {
  const empty = { data: [] as unknown[], error: null };

  function createThenableChain(): Record<string, unknown> {
    const chain: Record<string, unknown> = {};
    const api = {
      select: vi.fn(() => chain),
      insert: vi.fn(() => chain),
      update: vi.fn(() => chain),
      delete: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      in: vi.fn(() => chain),
      is: vi.fn(() => chain),
      neq: vi.fn(() => chain),
      gte: vi.fn(() => chain),
      lte: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      order: vi.fn(() => chain),
      single: vi.fn(async () => ({ data: null, error: null })),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(empty).then(resolve, reject),
    };
    Object.assign(chain, api);
    return chain;
  }

  const channel = {
    on: vi.fn(function (this: unknown) {
      return this;
    }),
    subscribe: vi.fn((cb?: (status: string) => void) => {
      if (typeof cb === 'function') cb('SUBSCRIBED');
      return { unsubscribe: vi.fn() };
    }),
  };
  return {
    from: vi.fn(() => createThenableChain()),
    rpc: vi.fn(async () => ({ data: [], error: null })),
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(),
  };
}

export function signedOutAuth() {
  return {
    getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
    onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
  };
}
