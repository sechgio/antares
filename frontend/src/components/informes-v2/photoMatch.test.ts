import { describe, expect, it } from 'vitest';
import { matchPhotosForId } from './photoMatch';
import { buildImagesByRecordId, normalizeRecordId } from '../../utils/recordMatching';

describe('informes-v2 photoMatch', () => {
  it('matchPhotosForId sorts by suffix and caps at 6', () => {
    const photos = [
      { name: 'R-900-3.jpg', src: '3' },
      { name: 'R-900-1.jpg', src: '1' },
      { name: 'R-900-2.jpg', src: '2' },
      { name: 'R-900-4.jpg', src: '4' },
      { name: 'R-900-5.jpg', src: '5' },
      { name: 'R-900-6.jpg', src: '6' },
      { name: 'R-900-7.jpg', src: '7' },
      { name: 'other.jpg', src: 'x' },
    ];
    const matched = matchPhotosForId(photos, 'R-900');
    expect(matched.map((p) => p.name)).toEqual([
      'R-900-1.jpg',
      'R-900-2.jpg',
      'R-900-3.jpg',
      'R-900-4.jpg',
      'R-900-5.jpg',
      'R-900-6.jpg',
    ]);
  });

  it('matchPhotosForId returns empty for blank id and dedupes case variants', () => {
    expect(matchPhotosForId([{ name: 'R-900-1.jpg', src: '1' }], '   ')).toEqual([]);
    const matched = matchPhotosForId(
      [
        { name: 'R-900-1.jpg', src: 'a' },
        { name: 'R-900-1.JPG', src: 'b' },
      ],
      'R-900',
    );
    expect(matched).toHaveLength(1);
    expect(matched[0].src).toBe('a');
  });

  it('indexed candidates preserve the full-scan matches, order, limit and first duplicate', () => {
    const photos = [
      { name: 'R-900-7.jpg', src: '7' },
      { name: 'R-900-1.JPG', src: 'first' },
      { name: 'R-900-1.jpg', src: 'duplicate' },
      { name: 'R-900-1-2.jpg', src: 'nested' },
      { name: 'R-900_2.png', src: '2' },
      { name: 'R-900-6.jpg', src: '6' },
      { name: 'R-900-5.jpg', src: '5' },
      { name: 'R-900-4.jpg', src: '4' },
      { name: 'R-900-3.jpg', src: '3' },
      { name: 'R.900-1.jpg', src: 'dot' },
      { name: ' plain .png', src: 'spaces' },
      { name: 'no-extension', src: 'extensionless' },
      { name: '__proto__-1.jpg', src: 'prototype' },
      { name: 'constructor.jpg', src: 'constructor' },
      { name: 'other.jpg', src: 'unrelated' },
    ];
    const originalOrder = [...photos];
    const ids = ['R-900', ' r-900 ', 'R-900-1', 'R.900', 'plain', 'no-extension', '__proto__', 'constructor', '', '   ', 'missing'];
    const index = buildImagesByRecordId(ids.map((photo_id) => ({ photo_id })), 'photo_id', photos, false);

    expect(index.get('r-900')?.map((photo) => photo.src)).toEqual(['7', 'first', 'duplicate', '2', '6', '5', '4', '3']);

    for (const id of ids) {
      const expected = matchPhotosForId(photos, id);
      const actual = matchPhotosForId(index.get(normalizeRecordId(id)) ?? [], id);
      expect(actual, id).toEqual(expected);
      actual.forEach((photo, i) => expect(photo).toBe(expected[i]));
    }
    expect(photos).toEqual(originalOrder);
    expect(matchPhotosForId(index.get('r-900') ?? [], 'R-900')[0].src).toBe('first');
  });
});
