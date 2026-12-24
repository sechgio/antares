import {
  EXCEL_TOKEN,
  generatePayloads,
  mockGenerate,
  mockKeysSet,
  mockPreview,
  OUTPUT_DIR,
  previewPayloads,
  renderView,
  reviewAndGenerate,
  selectOutputFolder,
  setupElectronApi,
  uploadExcel,
} from './ubicacionesViewTestFixtures';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AntaresAPIError } from '../api/core';

import { migratePlaintextApiKeys } from './ubicaciones/useUbicacionesApiKeys';
import { LS_API_KEYS } from './ubicaciones/ubicacionesTypes';

import { loadCustomStylesFromStorage } from './UbicacionesView';


it('retains legacy keys until encrypted storage confirms the migration', async () => {
  const original = JSON.stringify({ google: 'fixture' });
  localStorage.setItem(LS_API_KEYS, original);
  mockKeysSet.mockRejectedValueOnce(new Error('storage'));
  await expect(migratePlaintextApiKeys()).rejects.toThrow();
  expect(localStorage.getItem(LS_API_KEYS)).toBe(original);
  const confirmed = { keys: {}, configured: { google: true }, storage_confidential: true };
  mockKeysSet.mockResolvedValueOnce(confirmed);
  await migratePlaintextApiKeys();
  expect(localStorage.getItem(LS_API_KEYS)).toBeNull();
});

describe('UbicacionesView config sync', () => {
  beforeEach(() => {
    previewPayloads.length = 0;
    generatePayloads.length = 0;
    mockPreview.mockClear();
    mockGenerate.mockClear();
    setupElectronApi();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reuses the Excel upload and hides the previous row image until the new row is ready', async () => {
    renderView();
    await uploadExcel();
    await screen.findByAltText('Ubicacion COD-1');
    const previousImage = screen.getByAltText('Ubicacion COD-1');
    const previousResponse = await mockPreview.mock.results.at(-1)!.value;
    let finishNext: (response: Awaited<ReturnType<typeof mockPreview>>) => void = () => {};
    mockPreview.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishNext = resolve;
        }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fila siguiente' }));
    expect(previousImage).not.toBeInTheDocument();
    await waitFor(() => expect(mockPreview).toHaveBeenLastCalledWith(expect.objectContaining({ rowIndex: 1 })));
    finishNext({ ...previousResponse, cod_componente: 'COD-2', row_index: 1 });

    expect(await screen.findByAltText('Ubicacion COD-2')).toBeInTheDocument();
    expect(window.electronAPI!.fileStagedCreate).toHaveBeenCalledTimes(1);
  });

  it('removes the geocoded map when its only address is cleared', async () => {
    localStorage.setItem('antares:ubicaciones:inputMode', 'manual');
    localStorage.setItem('antares:ubicaciones:geocode', 'true');
    localStorage.setItem('antares:ubicaciones:manualData', JSON.stringify({ direccion: 'Calle 1' }));
    renderView();
    await screen.findByAltText('Ubicacion COD-1');

    fireEvent.change(screen.getByPlaceholderText('Ej. Av. Principal 123'), { target: { value: '' } });

    expect(screen.queryByAltText('Ubicacion COD-1')).not.toBeInTheDocument();
  });

  it('navigates to a valid row when the first Excel row has no coordinates', async () => {
    mockPreview.mockRejectedValueOnce(
      new AntaresAPIError('La fila no tiene coordenadas validas.', -32602, 'VALIDATION_ERROR', { total_filas: 2 }),
    );
    renderView();
    await uploadExcel();
    await screen.findByText('La fila no tiene coordenadas validas.');

    fireEvent.click(screen.getByRole('button', { name: 'Fila siguiente' }));

    expect(await screen.findByAltText('Ubicacion COD-1')).toBeInTheDocument();
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
  });

  it('mantiene el modo de salida y el diseño sin mostrar las acciones de configuración anterior', async () => {
    const key = 'antares:ubicaciones:recipe:v1';
    const stored = '{"version":2}';
    localStorage.setItem(key, stored);
    renderView();

    expect(screen.queryByText('Recordar configuración')).not.toBeInTheDocument();
    expect(screen.queryByText('Usar configuración anterior')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Consolidado$/i }));
    await waitFor(() => expect(localStorage.getItem('antares:ubicaciones:outputMode')).toBe('consolidado'));
    fireEvent.click(screen.getByRole('button', { name: /^Individual$/i }));
    expect(screen.getByRole('button', { name: /Personalización de Diseño/i })).toBeEnabled();
    await waitFor(() => expect(localStorage.getItem('antares:ubicaciones:outputMode')).toBe('individual'));
    expect(localStorage.getItem(key)).toBe(stored);
  });

  it('persists design settings across remount', async () => {
    const { unmount } = renderView();
    fireEvent.click(screen.getByRole('button', { name: /Personalización de Diseño/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Mapa$/i }));

    const zoomSlider = document.querySelector('input[type="range"][min="12"][max="20"]') as HTMLInputElement;
    expect(zoomSlider).toBeTruthy();
    fireEvent.change(zoomSlider, { target: { value: '15' } });

    await waitFor(() => {
      expect(localStorage.getItem('antares:ubicaciones:zoom')).toBe('15');
    });

    unmount();
    renderView();
    fireEvent.click(screen.getByRole('button', { name: /Personalización de Diseño/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Mapa$/i }));
    const restored = document.querySelector('input[type="range"][min="12"][max="20"]') as HTMLInputElement;
    expect(restored.value).toBe('15');
  });

  it('persists session config across remount', async () => {
    const { unmount } = renderView();

    fireEvent.click(screen.getByRole('button', { name: /Manual/i }));
    fireEvent.click(screen.getByRole('button', { name: /Horizontal/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /Consolidado/i })[0]);
    await selectOutputFolder();

    await waitFor(() => {
      expect(localStorage.getItem('antares:ubicaciones:inputMode')).toBe('manual');
      expect(localStorage.getItem('antares:ubicaciones:formato')).toBe('horizontal');
      expect(localStorage.getItem('antares:ubicaciones:outputMode')).toBe('consolidado');
    });

    unmount();
    renderView();

    expect(localStorage.getItem('antares:ubicaciones:inputMode')).toBe('manual');
    expect(localStorage.getItem('antares:ubicaciones:formato')).toBe('horizontal');
    expect(localStorage.getItem('antares:ubicaciones:outputMode')).toBe('consolidado');
    expect(screen.getByText(OUTPUT_DIR)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Generar PDF Consolidado/i })).toBeInTheDocument();
    expect(localStorage.getItem('antares:ubicaciones:recipe:v1')).toBeNull();
  });

  it('sends updated formato to preview when orientation changes', async () => {
    renderView();
    await uploadExcel();

    mockPreview.mockClear();
    previewPayloads.length = 0;
    fireEvent.click(screen.getByRole('button', { name: /Horizontal/i }));

    await waitFor(() => {
      expect(previewPayloads.some((p) => p.formato === 'horizontal')).toBe(true);
    });
  });

  it('sends full config to generarUbicaciones', async () => {
    renderView();
    await uploadExcel();
    await selectOutputFolder();

    fireEvent.click(screen.getByRole('button', { name: /Horizontal/i }));
    fireEvent.click(screen.getByRole('button', { name: /Consolidado/i }));

    mockGenerate.mockClear();
    await reviewAndGenerate();

    await waitFor(() => expect(mockGenerate).toHaveBeenCalled());
    const payload = generatePayloads.at(-1)!;
    expect(payload.excelPath).toBe(EXCEL_TOKEN);
    expect(payload.outputDir).toBe(OUTPUT_DIR);
    expect(payload.formato).toBe('horizontal');
    expect(payload.consolidado).toBe(true);
    expect(payload.provider).toBe('osm');
    expect(payload.zoom).toBe(18);
    expect(payload.customStyles).toBeTruthy();
  });

  it('shows manual coordinates as optional when address geocoding is enabled', async () => {
    renderView();
    fireEvent.click(screen.getByRole('button', { name: /Manual/i }));

    expect(screen.getByText('Latitud*')).toBeInTheDocument();
    expect(screen.getByText('Longitud*')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: /Geocodificar/i }));
    fireEvent.change(screen.getByPlaceholderText('Ej. Av. Principal 123'), {
      target: { value: 'Av. Nueva 123' },
    });

    await waitFor(() => {
      expect(screen.getByText('Latitud')).toBeInTheDocument();
      expect(screen.getByText('Longitud')).toBeInTheDocument();
    });
  });

  it('previews an address-only manual entry after switching from Excel', async () => {
    localStorage.setItem('antares:ubicaciones:geocode', 'true');
    localStorage.setItem(
      'antares:ubicaciones:manualData',
      JSON.stringify({ direccion: 'Av. Nueva 123', localidad: '', distrito: '', lat: '', lon: '', cod_componente: '' }),
    );

    renderView();
    fireEvent.click(screen.getByRole('button', { name: /Manual/i }));

    await waitFor(() => expect(mockPreview).toHaveBeenCalled());
    expect(previewPayloads.at(-1)?.geocode).toBe(true);
    expect(previewPayloads.at(-1)?.manualData).toEqual(
      expect.objectContaining({ direccion: 'Av. Nueva 123', lat: '', lon: '' }),
    );
  });

  it('sends geocode config to preview and generate when enabled', async () => {
    renderView();
    await uploadExcel();
    await selectOutputFolder();

    mockPreview.mockClear();
    previewPayloads.length = 0;
    fireEvent.click(screen.getByRole('checkbox', { name: /Geocodificar/i }));

    expect(screen.getByRole('textbox', { name: 'País (ISO)' })).toBeInTheDocument();

    await waitFor(() => {
      expect(previewPayloads.at(-1)?.geocode).toBe(true);
      expect(previewPayloads.at(-1)?.geocodeCountry).toBe('pe');
    });

    mockGenerate.mockClear();
    await reviewAndGenerate();

    await waitFor(() => expect(mockGenerate).toHaveBeenCalled());
    expect(generatePayloads.at(-1)!.geocode).toBe(true);
    expect(generatePayloads.at(-1)!.geocodeCountry).toBe('pe');
  });

  it('re-fetches excel preview when switching back from manual mode', async () => {
    renderView();
    await uploadExcel();

    mockPreview.mockClear();
    previewPayloads.length = 0;

    fireEvent.click(screen.getByRole('button', { name: /Manual/i }));
    fireEvent.change(screen.getByPlaceholderText('-12.3456'), { target: { value: '-12.05' } });
    fireEvent.change(screen.getByPlaceholderText('-77.1234'), { target: { value: '-77.04' } });

    await waitFor(() => expect(mockPreview).toHaveBeenCalled());

    mockPreview.mockClear();
    previewPayloads.length = 0;
    fireEvent.click(screen.getByRole('button', { name: /^Excel$/i }));

    await waitFor(() => {
      const last = previewPayloads.at(-1);
      expect(last?.excelPath).toBe(EXCEL_TOKEN);
      expect(last?.manualData).toBeUndefined();
    });
  });

  it('preview and generate share map/style config from the same state', async () => {
    renderView();
    await uploadExcel();
    await selectOutputFolder();

    fireEvent.click(screen.getByRole('button', { name: /Horizontal/i }));
    await waitFor(() => previewPayloads.some((p) => p.formato === 'horizontal'));

    mockGenerate.mockClear();
    await reviewAndGenerate();

    await waitFor(() => expect(mockGenerate).toHaveBeenCalled());

    const preview = previewPayloads.find((p) => p.formato === 'horizontal')!;
    const generate = generatePayloads.at(-1)!;

    expect(generate.formato).toBe(preview.formato);
    expect(generate.provider).toBe(preview.provider);
    expect(generate.zoom).toBe(preview.zoom);
    expect(generate.customStyles).toEqual(preview.customStyles);
  });

  it('sends recomposeOnly preview when overlay opacity changes', async () => {
    renderView();
    await uploadExcel();

    fireEvent.click(screen.getByRole('button', { name: /Personalización de Diseño/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Mapa$/i }));

    mockPreview.mockClear();
    previewPayloads.length = 0;

    const opacityLabel = screen.getByText('Opacidad');
    const opacitySlider = opacityLabel.parentElement?.querySelector('input[type="range"]');
    expect(opacitySlider).toBeTruthy();
    fireEvent.change(opacitySlider!, { target: { value: '200' } });

    await waitFor(() => {
      const last = previewPayloads.at(-1);
      expect(last?.recomposeOnly).toBe(true);
      expect((last?.customStyles as { map?: { overlayAlpha?: number } })?.map?.overlayAlpha).toBe(200);
    });
  });

  it('re-fetches map preview when zoom changes', async () => {
    renderView();
    await uploadExcel();

    fireEvent.click(screen.getByRole('button', { name: /Personalización de Diseño/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Mapa$/i }));

    mockPreview.mockClear();
    previewPayloads.length = 0;

    const zoomLabel = screen.getByText('Zoom');
    const zoomSlider = zoomLabel.parentElement?.querySelector('input[type="range"]');
    expect(zoomSlider).toBeTruthy();
    fireEvent.change(zoomSlider!, { target: { value: '16' } });

    await waitFor(() => {
      const last = previewPayloads.at(-1);
      expect(last?.recomposeOnly).toBe(false);
      expect(last?.zoom).toBe(16);
    });
  });

  it('sends updated manualData on text field change', async () => {
    renderView();

    fireEvent.click(screen.getByRole('button', { name: /Manual/i }));
    fireEvent.change(screen.getByPlaceholderText('-12.3456'), { target: { value: '-12.0464' } });
    fireEvent.change(screen.getByPlaceholderText('-77.1234'), { target: { value: '-77.0428' } });
    await waitFor(() => expect(mockPreview).toHaveBeenCalled());

    mockPreview.mockClear();
    previewPayloads.length = 0;

    fireEvent.change(screen.getByPlaceholderText('Ej. Av. Principal 123'), {
      target: { value: 'Av. Nueva 456' },
    });

    await waitFor(() => {
      const last = previewPayloads.at(-1);
      expect(last?.recomposeOnly).toBe(true);
      expect((last?.manualData as { direccion?: string })?.direccion).toBe('Av. Nueva 456');
    });
  });

  it('does not preview manual coords until both are valid', async () => {
    renderView();

    fireEvent.click(screen.getByRole('button', { name: /Manual/i }));
    mockPreview.mockClear();

    fireEvent.change(screen.getByPlaceholderText('-12.3456'), { target: { value: '-12.04' } });
    await new Promise((r) => setTimeout(r, 500));

    expect(mockPreview).not.toHaveBeenCalled();
  });

  it('loads manual preview on mount when coords are already saved', async () => {
    localStorage.setItem('antares:ubicaciones:inputMode', 'manual');
    localStorage.setItem(
      'antares:ubicaciones:manualData',
      JSON.stringify({
        cod_componente: 'UBI-1',
        direccion: 'Av. Test 1',
        localidad: 'Loc',
        distrito: 'Dist',
        lat: '-12.0464',
        lon: '-77.0428',
      }),
    );

    renderView();

    await waitFor(() => expect(mockPreview).toHaveBeenCalled());
    const last = previewPayloads.at(-1)!;
    expect(last.manualData).toMatchObject({ lat: '-12.0464', lon: '-77.0428' });
    expect(last.excelPath).toBeNull();
  });

  it('shows loading then preview after entering both manual coords', async () => {
    renderView();

    fireEvent.click(screen.getByRole('button', { name: /Manual/i }));
    mockPreview.mockClear();
    previewPayloads.length = 0;

    fireEvent.change(screen.getByPlaceholderText('-12.3456'), { target: { value: '-12.0464' } });
    fireEvent.change(screen.getByPlaceholderText('-77.1234'), { target: { value: '-77.0428' } });

    await waitFor(() => expect(mockPreview).toHaveBeenCalled());
    await waitFor(() => {
      expect(screen.getByAltText(/Ubicacion/i)).toBeInTheDocument();
    });
  });

  it('deep-merges partial customStyles from localStorage', () => {
    localStorage.setItem(
      'antares:ubicaciones:customStyles',
      JSON.stringify({ texts: { cod_componente: { fontSize: 99 } } }),
    );

    const styles = loadCustomStylesFromStorage();
    expect(styles.texts.cod_componente.fontSize).toBe(99);
    expect(styles.texts.direccion.fontSize).toBe(60);
    expect(styles.pin.scale).toBe(0.15);
    expect(styles.layout.yStart).toBe(120);
  });
});
