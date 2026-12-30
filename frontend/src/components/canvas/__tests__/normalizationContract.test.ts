import { describe, expect, it, vi } from 'vitest';
import normalizationCases from '../../../../../shared/canvas-normalization-cases.json';
import { normalizeDocument, type CanvasDocument } from '../types';
import { UnsupportedCanvasVersionError } from '../versionGate';

describe('Canvas normalization contract', () => {
  it('rechaza un esquema nuevo si el lector todavía solo entiende la versión 2', async () => {
    vi.resetModules();
    vi.doMock('../../../../../shared/canvas-schema.json', () => ({ default: { documentVersion: 3 } }));
    try {
      await expect(import('../versionGate')).rejects.toThrow(/Canvas.*3/);
    } finally {
      vi.doUnmock('../../../../../shared/canvas-schema.json');
      vi.resetModules();
    }
  });

  for (const testCase of normalizationCases.guideCases) {
    it(testCase.name, () => {
      const normalized = normalizeDocument(testCase.document as unknown as CanvasDocument);

      expect(normalized.guides).toEqual(testCase.expectedGuides);
    });
  }

  for (const testCase of normalizationCases.versionGateCases) {
    it(testCase.name, () => {
      const run = () => normalizeDocument(testCase.document as unknown as CanvasDocument);

      if (testCase.expectReject) {
        expect(run).toThrow(UnsupportedCanvasVersionError);
      } else {
        expect(run().id).toBe(testCase.document.id);
      }
    });
  }
});
