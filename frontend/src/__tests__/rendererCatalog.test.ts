import { expect, it } from 'vitest';
import catalog from '../../../shared/ipc-method-catalog.json';
import rendererCatalog from '../../../shared/ipc-method-catalog.json?renderer';

it('conserva solo las rutas, tiempos de espera y reintentos del catálogo IPC en la interfaz', () => {
  expect(rendererCatalog.timeouts).toEqual(catalog.timeouts);
  expect(Object.keys(rendererCatalog.methods)).toEqual(Object.keys(catalog.methods));
  for (const [method, spec] of Object.entries(catalog.methods)) {
    expect(rendererCatalog.methods[method]).toEqual(
      Object.fromEntries(Object.entries(spec).filter(([key]) => ['handler', 'timeout', 'idempotent'].includes(key))),
    );
  }
});
