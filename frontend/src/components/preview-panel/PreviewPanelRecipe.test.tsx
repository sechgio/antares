import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../hooks/useToast';
import { api } from '../../api';
import PreviewPanelView from './PreviewPanelView';
import Toast from '../ui/Toast';

const REPORT_RECIPE_KEY = 'antares:report-generator:recipe:v1';
const mockedApi = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('../../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api')>();
  return {
    ...actual,
    api: (mockedApi.current ??= {
      ...actual.api,
      spreadsheetParse: vi.fn(async () => ({
        workbookName: 'datos.csv',
        sheets: [
          {
            name: 'Sheet1',
            rows: [
              ['SGIO', 'OTRA'],
              ['1', '2'],
            ],
          },
        ],
        warnings: [],
      })),
      spreadsheetGetRows: vi.fn(),
      fileTokenCleanup: vi.fn(async () => ({ cleaned: true })),
    }) as typeof actual.api,
  };
});

vi.mock('../../utils/stageFile', () => ({
  stageFileForIpc: vi.fn(async () => 'ft_test'),
}));

function renderView() {
  return render(
    <ToastProvider>
      <PreviewPanelView />
      <Toast />
    </ToastProvider>,
  );
}

describe('configuraciones del Generador de Reportes', () => {
  beforeEach(() => {
    localStorage.clear();
    const win = window as unknown as { electronAPI?: Record<string, unknown> };
    win.electronAPI = {
      ...win.electronAPI,
      fileStagedCreate: vi.fn(),
      fileStagedAppend: vi.fn(),
      fileStagedComplete: vi.fn(),
      onNotify: vi.fn(() => () => undefined),
    };
  });

  it('mantiene la carga y el selector de plantilla sin mostrar ni aplicar la configuración guardada', async () => {
    localStorage.setItem(
      REPORT_RECIPE_KEY,
      JSON.stringify({
        version: 1,
        template: null,
        idColumn: 'NIS',
        mappings: { nis: 'NIS', direccion: 'Dirección' },
        requiresImages: false,
        exportScope: 'all',
        pdfQuality: 'high',
      }),
    );
    vi.mocked(api.spreadsheetParse).mockResolvedValueOnce({
      workbookName: 'datos.csv',
      sheets: [
        {
          name: 'Datos',
          rows: [
            ['NIS', 'Domicilio'],
            ['100', 'Av. Demo'],
          ],
        },
      ],
      warnings: [],
    });
    const saved = localStorage.getItem(REPORT_RECIPE_KEY);
    const { container } = renderView();
    expect(screen.getByLabelText('Subir plantilla HTML')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Elegir plantilla' })).toBeEnabled();
    expect(screen.queryByText('Recordar configuración')).not.toBeInTheDocument();
    expect(screen.queryByText('Usar configuración anterior')).not.toBeInTheDocument();
    fireEvent.change(container.querySelector('input[accept=".csv,.xlsx,.xls"]')!, {
      target: { files: [new File(['datos'], 'datos.csv')] },
    });
    fireEvent.click(await screen.findByLabelText('Cerrar vista previa'));
    expect(screen.queryByText(/Columnas cambiadas o ausentes/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Descargar PDF' })).toBeDisabled();
    expect(localStorage.getItem(REPORT_RECIPE_KEY)).toBe(saved);
  });

  it('reports the sheet and both physical columns instead of overwriting duplicate headers', async () => {
    vi.mocked(api.spreadsheetParse).mockResolvedValueOnce({
      workbookName: 'duplicado.csv',
      sheets: [
        {
          name: 'Datos',
          rows: [
            ['NIS', 'NIS'],
            ['100', '200'],
          ],
        },
      ],
      warnings: [],
    });
    const { container } = renderView();
    fireEvent.change(container.querySelector('input[accept=".csv,.xlsx,.xls"]')!, {
      target: { files: [new File(['datos'], 'duplicado.csv')] },
    });
    await screen.findByText(/Hoja «Datos»: Cabecera duplicada «NIS» en la fila 1, columnas A y B/);
    expect(screen.queryByText('1 registros cargados')).not.toBeInTheDocument();
    expect(screen.queryByText('Recordar configuración')).not.toBeInTheDocument();
  });
});
