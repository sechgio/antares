import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { ReactElement } from 'react';

export function renderStaticHtml(element: ReactElement): string {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    flushSync(() => {
      root.render(element);
    });
    return container.innerHTML;
  } finally {
    root.unmount();
  }
}
