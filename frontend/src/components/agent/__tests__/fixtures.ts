import { vi } from 'vitest';

export class FakeClipboardItem {
  constructor(public items: Record<string, Blob>) {}
}

export function stubClipboard() {
  const write = vi.fn(async (_items: FakeClipboardItem[]) => undefined);
  vi.stubGlobal('ClipboardItem', FakeClipboardItem);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { write, writeText: vi.fn(async () => undefined) } });
  return write;
}
