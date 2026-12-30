import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useCanvasOpenRequest } from '../hooks/useCanvasOpenRequest';

it('abre una sola vez, usa el manejador vigente y deja de escuchar al desmontar', () => {
  const key = 'agent:open:canvas';
  const notify = () => window.dispatchEvent(new CustomEvent('agent:open-module'));
  const first = vi.fn();
  const next = vi.fn();
  sessionStorage.setItem(key, 'initial');
  const hook = renderHook((open) => useCanvasOpenRequest(open), { initialProps: first });
  try {
    notify();
    expect(first).toHaveBeenCalledExactlyOnceWith('initial');
    const open = hook.result.current;
    hook.rerender(next);
    expect(hook.result.current).toBe(open);
    sessionStorage.setItem(key, 'new');
    notify();
    notify();
    expect(next).toHaveBeenCalledExactlyOnceWith('new');
    hook.unmount();
    sessionStorage.setItem(key, 'after');
    notify();
    expect(sessionStorage.getItem(key)).toBe('after');
    expect(next).toHaveBeenCalledTimes(1);
  } finally {
    sessionStorage.removeItem(key);
  }
});
