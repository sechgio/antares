import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  generatePayloads,
  mockBatch,
  mockGenerate,
  mockPreview,
  OUTPUT_DIR,
  previewPayloads,
  renderView,
  selectOutputFolder,
  setupElectronApi,
  uploadExcel,
} from './ubicacionesViewTestFixtures';

describe('UbicacionesView batch', () => {
  beforeEach(() => {
    previewPayloads.length = 0;
    generatePayloads.length = 0;
    mockPreview.mockClear();
    mockGenerate.mockClear();
    mockBatch.mockClear();
    setupElectronApi();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reviews before writing and retries only the failed physical row', async () => {
    renderView();
    await uploadExcel();
    await selectOutputFolder();

    fireEvent.click(screen.getByRole('button', { name: 'Revisar lote' }));
    expect(await screen.findByText(/Solo se procesa la primera hoja/)).toBeInTheDocument();
    expect(await screen.findByText('Consulta · Fila 3')).toBeInTheDocument();
    expect(screen.getByText('Faltan coordenadas válidas')).toBeInTheDocument();
    expect(mockGenerate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Generar filas válidas' }));
    expect(await screen.findByText('COD-1.pdf')).toBeInTheDocument();
    expect(screen.getByText('COD-3.pdf')).toBeInTheDocument();
    const corrected = new File(['corrección'], 'corregido.xlsx');
    fireEvent.change(screen.getByLabelText('Excel corregido'), { target: { files: [corrected] } });
    expect(await screen.findByText('COD-2.pdf')).toBeInTheDocument();
    expect(generatePayloads.at(-1)).toMatchObject({
      outputDir: OUTPUT_DIR,
      batch: {
        action: 'retry',
        rows: [
          { row: 2, selected: false },
          { row: 3, selected: true },
          { row: 4, selected: false },
        ],
      },
    });
    expect(screen.getByText('COD-1.pdf')).toBeInTheDocument();
    expect(screen.getByText('COD-3.pdf')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a vista previa' }));
    expect(screen.queryByRole('region', { name: 'Revisión del lote' })).not.toBeInTheDocument();
  });

  it('drops a review response received after changing the source mode', async () => {
    renderView();
    await uploadExcel();
    let resolveReview!: (value: Awaited<ReturnType<typeof mockBatch>>) => void;
    mockBatch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReview = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Revisar lote' }));
    await waitFor(() => expect(mockBatch).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Manual/i }));
    resolveReview({ batchRevision: 'result-tardío', batchHeaders: [], batchRows: [] });
    await waitFor(() => expect(screen.queryByText('Procesando lote…')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^Excel$/i }));
    expect(screen.queryByRole('region', { name: 'Revisión del lote' })).not.toBeInTheDocument();
  });
});
