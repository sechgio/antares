import { describe, expect, it } from 'vitest';
import { matchesRecordId } from '../../utils/recordMatching';

describe('recordMatching matchesRecordId', () => {
  it('matches basename with optional [-_]\\d+ suffix (aligned with canvas excel)', () => {
    expect(matchesRecordId('ABC-1.jpg', 'ABC')).toBe(true);
    expect(matchesRecordId('ABC_2.png', 'ABC')).toBe(true);
    expect(matchesRecordId('XYZ-1.jpg', 'ABC')).toBe(false);
    expect(matchesRecordId('ABC', 'ABC')).toBe(true);
    expect(matchesRecordId('ABC-1', 'ABC')).toBe(true);
    expect(matchesRecordId('ABC.pdf', 'ABC')).toBe(true);
    expect(matchesRecordId('ABC.pdf', 123)).toBe(false);
    expect(matchesRecordId('123-1.webp', 123)).toBe(true);
  });

  it('keeps separators inside the id and ignores case when matching a numbered photo', () => {
    expect(matchesRecordId('R-900.jpg', 'R-900')).toBe(true);
    expect(matchesRecordId('r-900-1.JPG', 'R-900')).toBe(true);
    expect(matchesRecordId('R-900_2.png', 'R-900')).toBe(true);
    expect(matchesRecordId('R-901-1.jpg', 'R-900')).toBe(false);
    expect(matchesRecordId('R-900-1.jpg', '  ')).toBe(false);
    expect(matchesRecordId('R.900-1.jpg', 'R.900')).toBe(true);
  });
});
