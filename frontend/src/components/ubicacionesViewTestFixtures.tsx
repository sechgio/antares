import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, vi } from 'vitest';

export const previewPayloads: Record<string, unknown>[] = [];
export const generatePayloads: Record<string, unknown>[] = [];

export const EXCEL_TOKEN = 'antares-read-test-token';
export const OUTPUT_DIR = 'C:\\salida\\ubicaciones';

const { mockPreview, mockGenerate, mockKeysGet, mockKeysSet, mockDialogFolder } = vi.hoisted(() => ({
  mockPreview: vi.fn(async (body: Record<string, unknown>) => {
    previewPayloads.push(body);
    return {
      image: 'data:image/png;base64,abc',
      cod_componente: 'COD-1',
      direccion: 'Calle 1',
      localidad: 'Loc',
      distrito: 'Dist',
      datos: {
        cod_componente: 'COD-1',
        lat: -12.0,
        lon: -77.0,
        direccion: 'Calle 1',
        localidad: 'Loc',
        distrito: 'Dist',
      },
      total_filas: 2,
      row_index: (body.rowIndex as number) ?? 0,
      formato: body.formato as string,
    };
  }),
  mockGenerate: vi.fn(async (body: Record<string, unknown>) => {
    generatePayloads.push(body);
    return {
      generados: 1,
      fallidos: 0,
      outputDir: OUTPUT_DIR,
      consolidado: Boolean(body.consolidado),
      consolidatedPath: null,
    };
  }),
  mockKeysGet: vi.fn(async () => ({ keys: {} })),
  mockKeysSet: vi.fn(async (keys: Record<string, string>) => ({ keys })),
  mockDialogFolder: vi.fn(async () => ({ folder: OUTPUT_DIR, paths: [OUTPUT_DIR] })),
}));

const mockBatch = vi.hoisted(() =>
  vi.fn(async (body: Record<string, unknown>) => {
    const action = (body.batch as { action: string }).action;
    const core = {
      sheet: 'Consulta',
      fingerprint: 'a'.repeat(64),
      codeId: 'b'.repeat(64),
      reason: null,
      filename: null,
      pdfReceipt: null,
      page: null,
    };
    const rows = [
      { ...core, row: 2, code: 'COD-1', state: 'ready' },
      { ...core, row: 3, code: 'COD-2', state: 'omitted', reason: 'Faltan coordenadas válidas' },
      { ...core, row: 4, code: 'COD-3', state: 'ready' },
    ];
    if (action === 'review')
      return { batchRevision: 'revision-test', batchHeaders: ['codigo', 'latitud'], batchRows: rows };
    await mockGenerate(body);
    if (action === 'retry') {
      return { batchRows: [{ ...rows[1], state: 'written', reason: null, filename: 'COD-2.pdf' }] };
    }
    return {
      batchRows: rows.map((row) =>
        row.state === 'ready' ? { ...row, state: 'written', filename: `${row.code}.pdf` } : row,
      ),
    };
  }),
);

vi.mock('../api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/core')>()),
  _invoke: (_method: string, params: Record<string, unknown>) => mockBatch(params),
}));

vi.mock('../api', () => ({
  api: {
    previewUbicacion: mockPreview,
    generarUbicaciones: mockGenerate,
    ubicacionesKeysGet: mockKeysGet,
    ubicacionesKeysSet: mockKeysSet,
    dialogFolder: mockDialogFolder,
  },
}));

vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));

import { UbicacionesView } from './UbicacionesView';

export function setupElectronApi() {
  const electronApi = window.electronAPI!;
  Object.defineProperty(electronApi, 'fileStagedCreate', {
    value: vi.fn(async () => ({ token: 'antares-staged-test' })),
    configurable: true,
  });
  Object.defineProperty(electronApi, 'fileStagedAppend', {
    value: vi.fn(async () => ({ bytesWritten: 6 })),
    configurable: true,
  });
  Object.defineProperty(electronApi, 'fileStagedComplete', {
    value: vi.fn(async () => ({ file_token: EXCEL_TOKEN })),
    configurable: true,
  });
}

export async function uploadExcel() {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(['excel'], 'test.xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => expect(mockPreview).toHaveBeenCalled());
}

export async function selectOutputFolder() {
  fireEvent.click(screen.getByRole('button', { name: /Seleccionar carpeta/i }));
  await waitFor(() => {
    expect(localStorage.getItem('antares:ubicaciones:outputDir')).toBe(OUTPUT_DIR);
  });
}

export async function reviewAndGenerate() {
  fireEvent.click(screen.getByRole('button', { name: 'Revisar lote' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Generar filas válidas' }));
}

export function renderView() {
  return render(<UbicacionesView />);
}

export { mockPreview, mockGenerate, mockKeysSet, mockBatch };
