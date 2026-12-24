const MAX_RETRIES_IN_FLIGHT = 2;
const MAX_PENDING_RETRIES = 64;
const MAX_DELAY_MS = 10_000;
const QUEUE_GRACE_MS = 2_000;

type Waiter = { due: number; resolve: (admitted: boolean) => void };
const queue: Waiter[] = [];
let active = 0;
let wakeup: ReturnType<typeof setTimeout> | undefined;

function drain() {
  clearTimeout(wakeup);
  while (queue.length) {
    const { due, resolve } = queue[0];
    const now = performance.now();
    const expires = due + QUEUE_GRACE_MS;
    if (now >= expires) {
      queue.shift();
      resolve(false);
      continue;
    }
    const next = active >= MAX_RETRIES_IN_FLIGHT ? expires : due;
    if (now < next) {
      wakeup = setTimeout(drain, Math.ceil(next - now));
      return;
    }
    queue.shift();
    active++;
    resolve(true);
  }
}

export async function retryIpcRead<T>(delay: number, error: unknown, read: () => Promise<T>): Promise<T> {
  if (delay > MAX_DELAY_MS || active + queue.length >= MAX_PENDING_RETRIES) throw error;
  const admitted = await new Promise<boolean>((resolve) => {
    const waiter = { due: performance.now() + delay, resolve };
    const index = queue.findIndex((entry) => entry.due > waiter.due);
    queue.splice(index === -1 ? queue.length : index, 0, waiter);
    if (queue[0] === waiter) drain();
  });
  if (!admitted) throw error;
  try {
    return await read();
  } finally {
    active--;
    drain();
  }
}
