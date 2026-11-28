import { describe, expect, it } from 'vitest';
import normalizationCases from '../../../../../shared/canvas-normalization-cases.json';
import { normalizeDocument, type CanvasDocument } from '../types';
import { UnsupportedCanvasVersionError } from '../versionGate';

describe('Canvas normalization contract', () => {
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
