import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useFollowBottom } from './useFollowBottom';

afterEach(() => vi.unstubAllGlobals());

it('mantiene el enlace HTML al dividir y reunir el chat, hasta que se desplaza la lectura', () => {
  let resize!: () => void;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const list = document.createElement('div');
  const link = document.createElement('button');
  link.dataset.htmlLink = '';
  list.append(link);
  list.scrollTop = 500;
  let width = 900;
  Object.defineProperty(list, 'clientWidth', { get: () => width });
  vi.spyOn(link, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, (width === 900 ? 600 : 740) - list.scrollTop, 240, 24),
  );
  renderHook(() => useFollowBottom({ current: list }, { current: false }));
  fireEvent.click(link);
  width = 480;
  resize();
  expect(link.getBoundingClientRect().top).toBe(100);
  fireEvent.scroll(list);
  width = 900;
  resize();
  expect(list.scrollTop).toBe(500);
  list.scrollTop = 300;
  fireEvent.scroll(list);
  width = 480;
  resize();
  expect(list.scrollTop).toBe(300);
});
