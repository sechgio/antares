import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockApi, selectFiles } from './conversionViewFixture';

describe('ConversionView keyboard deletion guard', () => {
  it('Backspace while typing in a text input does not delete selected files', async () => {
    await selectFiles('C:\\fotos\\IMG_0001.jpg');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Seleccionar todo/i }));
    });
    await waitFor(() => expect(screen.getByText('1 seleccionado')).toBeInTheDocument());

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    try {
      fireEvent.keyDown(input, { key: 'Backspace' });

      expect(screen.getByText('1 seleccionado')).toBeInTheDocument();
    } finally {
      document.body.removeChild(input);
    }
  });
});

describe('ConversionView start-button double-submit guard', () => {
  it('flips the start button to Detener while the start request is in flight (no double submit)', async () => {
    mockApi.dialogDest.mockResolvedValueOnce({ paths: ['C:\\salida'] });

    let resolveStart: (v: { started: boolean }) => void = () => {};
    mockApi.startProcess.mockImplementation(
      () => new Promise<{ started: boolean }>((r) => { resolveStart = r; }),
    );

    await selectFiles('C:\\fotos\\IMG_0001.jpg');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /carpeta de destino/i }));
    });
    await waitFor(() => expect(mockApi.dialogDest).toHaveBeenCalled());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Iniciar conversión/i }));
    });

    await waitFor(() => expect(screen.getByRole('button', { name: /Detener/i })).toBeInTheDocument());
    expect(mockApi.startProcess).toHaveBeenCalledTimes(1);

    mockApi.cancelProcess.mockRejectedValueOnce(new Error('IPC timeout'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Detener/i }));
    });
    expect(await screen.findByText(/No se pudo confirmar la cancelación/)).toBeInTheDocument();
    expect(mockApi.startProcess).toHaveBeenCalledTimes(1);
    expect(mockApi.cancelProcess).toHaveBeenCalled();

    await act(async () => { resolveStart({ started: true }); });
  });
});
