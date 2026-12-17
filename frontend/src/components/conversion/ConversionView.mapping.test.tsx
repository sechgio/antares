import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockApi, selectFiles } from './conversionViewFixture';

async function importWorkbook(path: string) {
  await selectFiles('C:\\fotos\\IMG_0001.jpg');
  mockApi.dialogFiles.mockResolvedValueOnce({ paths: [path] });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Base de datos|BD/i }));
  });
  await waitFor(() => expect(mockApi.dbParseMapping).toHaveBeenCalled(), { timeout: 5000 });
}

describe('ConversionView mapping auto-detection', () => {
  it('previews an ID+RENOMBRE mapping without importing the workbook as a catalog', async () => {
    mockApi.dbParseMapping.mockResolvedValueOnce({
      mapping: { 'IMG_0001.jpg': 'fachada_norte' },
      id_column: 'id',
      rename_column: 'renombre',
      columns: ['id', 'renombre'],
      totalEntries: 1,
      matchedFiles: 1,
      unmatchedFiles: [],
      orphanEntries: [],
      collisions: [],
    });

    mockApi.preview.mockResolvedValue({
      preview: [{ origen: 'IMG_0001.jpg', nuevo: 'fachada_norte.jpg', en_bd: true }],
    });

    await importWorkbook('C:\\mapeo\\renombres.xlsx');
    expect(mockApi.importExcel).not.toHaveBeenCalled();

    expect(await screen.findByText('Mapeo directo activo')).toBeInTheDocument();
    await waitFor(() => {
      expect(mockApi.preview).toHaveBeenCalledWith(
        expect.objectContaining({
          patron: '{renombre}{ext}',
          mapping: { 'IMG_0001.jpg': 'fachada_norte' },
        }),
      );
    });
  });

  it('falls back to catalog import when the Excel is not a mapping schema', async () => {
    mockApi.dbParseMapping.mockRejectedValueOnce(new Error('No se detectó una columna ID'));
    mockApi.importExcel.mockResolvedValue({ imported: 5 });

    await importWorkbook('C:\\catalogo\\productos.xlsx');
    await waitFor(() => expect(mockApi.importExcel).toHaveBeenCalled(), { timeout: 5000 });
  });

  it('sends record sequence mode to preview and processing', async () => {
    mockApi.getDbColumns.mockResolvedValue({
      columns: ['codigo'],
      records: [{ codigo: '4210502' }],
      total: 1,
    });
    mockApi.dialogDest.mockResolvedValueOnce({ paths: ['C:\\salida'] });
    await selectFiles('C:\\fotos\\4210502 (7).jpg');
    await waitFor(() => expect(mockApi.preview).toHaveBeenCalledWith(
      expect.objectContaining({ sequence_mode: 'record' }),
    ));

    const perRowLabel = screen.getByText('Por fila de BD');
    const perRowToggle = perRowLabel.parentElement?.parentElement?.querySelector('[role="switch"]');
    expect(perRowToggle).not.toBeNull();
    fireEvent.click(perRowToggle as HTMLElement);
    await waitFor(() => expect(mockApi.preview).toHaveBeenLastCalledWith(
      expect.objectContaining({ sequence_mode: 'global' }),
    ));
    fireEvent.click(perRowToggle as HTMLElement);
    await waitFor(() => expect(mockApi.preview).toHaveBeenLastCalledWith(
      expect.objectContaining({ sequence_mode: 'record' }),
    ));

    fireEvent.click(screen.getByRole('button', { name: /carpeta de destino/i }));
    await waitFor(() => expect(mockApi.dialogDest).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Iniciar conversión/i }));
    await waitFor(() => expect(mockApi.startProcess).toHaveBeenCalledWith(
      expect.objectContaining({ sequence_mode: 'record' }),
    ));
  });
});
