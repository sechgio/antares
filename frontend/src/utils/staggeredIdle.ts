export function runStaggeredIdle(tasks: Array<() => unknown>, initialDelayMs: number): () => void {
  let index = 0;
  let idleId: number | undefined;
  let timerId: number | undefined;
  const schedule = () => {
    if (index >= tasks.length) return;
    const ric = window.requestIdleCallback?.bind(window);
    if (ric) {
      idleId = ric(next, { timeout: 1200 });
    } else {
      timerId = window.setTimeout(next, 200);
    }
  };
  function next() {
    const task = tasks[index];
    index += 1;
    if (!task) return;
    void task();
    schedule();
  }
  const initial = window.setTimeout(schedule, initialDelayMs);
  return () => {
    window.clearTimeout(initial);
    if (timerId !== undefined) window.clearTimeout(timerId);
    if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
  };
}
