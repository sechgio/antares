import { describe, expect, it } from 'vitest';
import { isValidCoord, parseCombinedCoords } from './coords';

describe('parseCombinedCoords', () => {
  it.each([
    ['-11.968553377375565, -76.97854079771369', '-11.968553377375565', '-76.97854079771369'],
    ['-12.0464,-77.0428', '-12.0464', '-77.0428'],
  ])('preserves both coordinates in %s', (input, lat, lon) => {
    expect(parseCombinedCoords(input)).toEqual({ lat, lon });
  });

  it.each(['-12.3456', 'abc, def', '-12.0464, -77.', '-12.0464,', ', -77.0428'])(
    'rejects an incomplete or non-numeric pair: %s',
    (input) => {
      expect(parseCombinedCoords(input)).toBeNull();
    },
  );
});

describe('isValidCoord', () => {
  it('accepts complete numeric coordinates', () => {
    expect(isValidCoord('-11.968674')).toBe(true);
    expect(isValidCoord('-77.0428')).toBe(true);
  });

  it('rejects incomplete or non-numeric values', () => {
    expect(isValidCoord('-77.')).toBe(false);
    expect(isValidCoord('')).toBe(false);
    expect(isValidCoord('abc')).toBe(false);
  });
});
