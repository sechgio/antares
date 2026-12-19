import { afterEach, expect, it, vi } from 'vitest';

const render = vi.hoisted(() => vi.fn());
vi.mock('react-dom/client', () => ({ default: { createRoot: () => ({ render }) } }));
vi.mock('../App', () => ({ default: () => null }));
vi.mock('../utils/themeApplier', () => ({ restoreCachedTheme: vi.fn() }));
vi.mock('../utils/rum', () => ({ initRUM: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

it('pide el catálogo antes del primer render y comparte la respuesta con el generador', async () => {
  const invoke = vi.fn().mockResolvedValue({ templates: [{ name: 'a.html' }] });
  if (!window.electronAPI) throw new Error('Falta el puente de Electron');
  window.electronAPI = { ...window.electronAPI, invoke };
  await import('../main');
  expect(invoke).toHaveBeenCalledWith('templates_list', undefined);
  expect(invoke).toHaveBeenCalledBefore(render);
  const { api, invalidateApiCache } = await import('../api');
  expect(await api.templatesList()).toEqual({ templates: [{ name: 'a.html' }] });
  expect(invoke).toHaveBeenCalledTimes(1);
  invalidateApiCache();
});

it('si la precarga falla, muestra la ventana y permite volver a consultar', async () => {
  const invoke = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ templates: [] });
  const reportRendererError = vi.fn();
  if (!window.electronAPI) throw new Error('Falta el puente de Electron');
  window.electronAPI = { ...window.electronAPI, invoke, reportRendererError };
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await import('../main');
  expect(render).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  expect(reportRendererError).toHaveBeenCalledWith(expect.objectContaining({ view: 'api:templates_list' }));
  const { api, invalidateApiCache } = await import('../api');
  expect(await api.templatesList()).toEqual({ templates: [] });
  expect(invoke).toHaveBeenCalledTimes(2);
  invalidateApiCache();
});
