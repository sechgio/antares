import { describe, expect, it } from 'vitest';
import { arrayBufferToBase64, base64ToBytes, bytesToBase64 } from './bytesToBase64';

describe('bytesToBase64', () => {
  it('encodes empty input', () => {
    expect(bytesToBase64(new Uint8Array())).toBe('');
    expect(arrayBufferToBase64(new ArrayBuffer(0))).toBe('');
  });

  it('matches btoa and decodes small payloads with either padding length', () => {
    for (const text of ['Hello', 'Antares optimizador']) {
      const bytes = new TextEncoder().encode(text);
      const expected = btoa(text);
      expect(bytesToBase64(bytes)).toBe(expected);
      expect(arrayBufferToBase64(bytes.buffer)).toBe(expected);
      expect(Array.from(base64ToBytes(expected))).toEqual(Array.from(bytes));
    }
  });

  it('preserves every byte across chunk boundaries', () => {
    for (const size of [0x8000 + 100, 0x10000]) {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
      const encoded = arrayBufferToBase64(bytes.buffer);
      expect(encoded).toBe(bytesToBase64(bytes));
      const decoded = atob(encoded);
      expect(decoded.length).toBe(bytes.length);
      expect(bytes.every((value, index) => decoded.charCodeAt(index) === value)).toBe(true);
    }
  });

  it('encodes large non-aligned views without one growing binary string', () => {
    const bytes = new Uint8Array(2 * 1024 * 1024 + 5);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    const view = bytes.subarray(1, bytes.length - 2);

    const decoded = base64ToBytes(bytesToBase64(view));
    expect(decoded.length).toBe(view.length);
    expect(decoded.every((value, index) => value === view[index])).toBe(true);
  });
});

describe('base64ToBytes', () => {
  it('handles empty input', () => {
    expect(base64ToBytes('').length).toBe(0);
  });
});
