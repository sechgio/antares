import { afterEach, expect, it, vi } from 'vitest';
import { afterFirstPaint } from './afterFirstPaint';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function observePaint() {
  vi.useFakeTimers();
  const observe = vi.fn();
  const disconnect = vi.fn();
  let notify: (name: string) => void;
  vi.stubGlobal(
    'PerformanceObserver',
    class {
      static supportedEntryTypes = ['paint'];
      observe = observe;
      disconnect = disconnect;
      constructor(callback: (entries: { getEntries: () => { name: string }[] }) => void) {
        notify = (name) => callback({ getEntries: () => [{ name }] });
      }
    },
  );
  return { observe, disconnect, paint: () => notify('first-contentful-paint'), blank: () => notify('first-paint') };
}

it('espera al primer contenido y recibe también la pintura anterior al montaje', () => {
  const observer = observePaint();
  const run = vi.fn();
  afterFirstPaint(run);
  expect(observer.observe).toHaveBeenCalledWith({ type: 'paint', buffered: true });
  observer.blank();
  expect(run).not.toHaveBeenCalled();
  observer.paint();
  expect(observer.disconnect).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(2000);
  expect(run).toHaveBeenCalledOnce();
});

it('arranca una sola vez aunque la ventana siga oculta al agotarse el plazo', () => {
  const observer = observePaint();
  const run = vi.fn();
  afterFirstPaint(run);
  vi.advanceTimersByTime(1499);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledOnce();
  observer.paint();
  expect(run).toHaveBeenCalledOnce();
});

it('cancela el observador, el plazo y las notificaciones pendientes al desmontar', () => {
  const observer = observePaint();
  const run = vi.fn();
  const cancel = afterFirstPaint(run);
  cancel();
  observer.paint();
  vi.runAllTimers();
  expect(observer.disconnect).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
});
