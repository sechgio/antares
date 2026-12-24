import { beforeAll } from 'vitest';

beforeAll(() => {
  if (typeof HTMLDialogElement.prototype.showModal === 'function') return;
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  return () => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  };
});
