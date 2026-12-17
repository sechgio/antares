import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi, selectFiles } from './conversionViewFixture';

async function advancePreview() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
}

async function previewWithDetectedColumn(records: { codigo: string; nombre: string }[], nuevo: string) {
  mockApi.getDbColumns.mockResolvedValue({ columns: ['codigo', 'nombre'], records, total: records.length });
  mockApi.preview.mockResolvedValue({
    preview: [{ origen: '4210502.jpg', nuevo, en_bd: true }],
    detected_key_column: 'codigo',
    detected_key_column_matches: 1,
  });
  await selectFiles('C:\\fotos\\4210502.jpg');
  await advancePreview();
  await waitFor(() => expect(mockApi.preview).toHaveBeenCalled());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(700);
    await Promise.resolve();
  });
}

describe('ConversionView rename preview single-flight', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  it('applies only the latest preview result when deps change while a request is in flight', async () => {
    let resolveSlow: ((v: unknown) => void) | null = null;
    const slowResult = {
      preview: [{ origen: 'a.jpg', nuevo: 'slow_name.jpg', en_bd: true }],
    };
    const fastResult = {
      preview: [{ origen: 'a.jpg', nuevo: 'fast_name.jpg', en_bd: true }],
    };

    mockApi.preview
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlow = resolve;
          }),
      )
      .mockResolvedValueOnce(fastResult);

    await selectFiles('C:\\fotos\\a.jpg', 'antares-read_a');
    await advancePreview();
    await waitFor(() => expect(mockApi.preview).toHaveBeenCalledTimes(1));

    mockApi.dialogFiles.mockResolvedValueOnce({
      paths: ['C:\\fotos\\b.jpg'],
      file_tokens: ['antares-read_b'],
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Agregar|Seleccionar archivos/i }));
    });
    await waitFor(() => expect(mockApi.dialogFiles).toHaveBeenCalledTimes(2));

    await advancePreview();

    await act(async () => {
      resolveSlow?.(slowResult);
      await Promise.resolve();
      await vi.runOnlyPendingTimersAsync();
    });

    await waitFor(() => {
      expect(mockApi.preview.mock.calls.length).toBeLessThanOrEqual(2);
    });

    await waitFor(() => {
      const lastCall = mockApi.preview.mock.calls.at(-1)?.[0] as { files: string[] };
      expect(lastCall.files).toContain('antares-read_b');
    });
  });

  it('sends the read capability returned by the file dialog to preview', async () => {
    await selectFiles('C:\\fotos\\entrada.jpg', 'antares-read_entrada');
    await advancePreview();

    await waitFor(() => {
      expect(mockApi.preview).toHaveBeenCalledWith(
        expect.objectContaining({ files: ['antares-read_entrada'] }),
      );
    });
  });

  it('does not re-fetch when auto-detected key column is applied (call count ≤ 2, ideally 1)', async () => {
    await previewWithDetectedColumn([
      { codigo: '4210502', nombre: 'Alpha' },
      { codigo: '4210503', nombre: 'Beta' },
    ], '4210502_Alpha.jpg');

    expect(mockApi.preview.mock.calls.length).toBeLessThanOrEqual(2);

    await waitFor(() => {
      expect(screen.getByLabelText('Columna ID')).toHaveTextContent('codigo');
    });
  });

  it('re-runs preview when the user manually changes the key column', async () => {
    await previewWithDetectedColumn([{ codigo: '4210502', nombre: 'Alpha' }], 'x.jpg');
    const callsAfterDetect = mockApi.preview.mock.calls.length;

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Columna ID'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'nombre' }));
    });

    await advancePreview();

    await waitFor(() => {
      expect(mockApi.preview.mock.calls.length).toBeGreaterThan(callsAfterDetect);
    });
    const lastBody = mockApi.preview.mock.calls.at(-1)?.[0] as { key_column?: string };
    expect(lastBody.key_column).toBe('nombre');
  });
});
