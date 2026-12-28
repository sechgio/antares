import { describe, it, expect } from 'vitest';
import { chunkArray, IMAGES_PER_PAGE } from '../constants';
import { sessionToStored, storedToSession } from './storage';
import type { EvidenciaSession } from '../types';

describe('evidencia-volanteo storage', () => {
  it('round-trips session metadata without images', () => {
    const session: EvidenciaSession = {
      title: 'EVIDENCIAS TEST',
      cuadranteLabel: 'SECTOR AFECTADO:',
      showCuadranteLabel: false,
      cuadranteRanges: [{ id: 'r1', fromPage: 1, toPage: 1, cuadrante: 'CHORRILLOS' }],
      logoLeft: null,
      logoRight: null,
      images: [],
      updatedAt: 1,
    };
    const stored = sessionToStored(session);
    const restored = storedToSession(stored);
    expect(restored.title).toBe(session.title);
    expect(restored.cuadranteLabel).toBe('SECTOR AFECTADO:');
    expect(restored.showCuadranteLabel).toBe(false);
    expect(restored.cuadranteRanges[0].cuadrante).toBe('CHORRILLOS');
    expect(restored.images).toHaveLength(0);
  });

  it('defaults cuadrante label options for legacy sessions', () => {
    const restored = storedToSession({
      title: 'LEGACY',
      cuadranteRanges: [{ id: 'r1', fromPage: 1, toPage: 1, cuadrante: 'ZONA' }],
      logoLeft: null,
      logoRight: null,
      images: [],
      updatedAt: 1,
    });
    expect(restored.cuadranteLabel).toBe('CUADRANTE AFECTADO:');
    expect(restored.showCuadranteLabel).toBe(true);
  });

  it('chunks images into pages of six', () => {
    expect(chunkArray([1, 2, 3, 4, 5, 6, 7], IMAGES_PER_PAGE)).toEqual([[1, 2, 3, 4, 5, 6], [7]]);
  });
});