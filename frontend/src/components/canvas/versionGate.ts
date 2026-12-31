import schema from '../../../../shared/canvas-schema.json';

if (schema.documentVersion !== 2) {
  throw new Error(`El esquema de Canvas v${schema.documentVersion} no coincide con el lector v2.`);
}
export const CANVAS_DOCUMENT_VERSION: 2 = schema.documentVersion;

export class UnsupportedCanvasVersionError extends Error {
  constructor(readonly foundVersion: number) {
    super(
      `El documento Canvas usa el formato v${foundVersion}, más reciente que v${CANVAS_DOCUMENT_VERSION}; actualiza Antares para abrirlo`,
    );
    this.name = 'UnsupportedCanvasVersionError';
  }
}

export function assertSupportedCanvasVersion(version: unknown): void {
  if (typeof version === 'number' && Number.isFinite(version) && version > CANVAS_DOCUMENT_VERSION) {
    throw new UnsupportedCanvasVersionError(version);
  }
}
