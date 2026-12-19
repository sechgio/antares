export function afterFirstPaint(run: () => void): () => void {
  if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('paint')) {
    const timer = window.setTimeout(run, 0);
    return () => window.clearTimeout(timer);
  }

  let pending = true;
  const observer = new PerformanceObserver((entries) => {
    if (entries.getEntries().some((entry) => entry.name === 'first-contentful-paint')) start();
  });
  const timeout = window.setTimeout(start, 1500);
  function cancel() {
    if (!pending) return;
    pending = false;
    observer.disconnect();
    window.clearTimeout(timeout);
  }
  function start() {
    if (!pending) return;
    cancel();
    run();
  }
  observer.observe({ type: 'paint', buffered: true });
  return cancel;
}
