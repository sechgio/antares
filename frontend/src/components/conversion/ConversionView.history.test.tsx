import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ConversionPresets from './ConversionPresets';
import { ToastProvider } from '../../hooks/useToast';
import ToastContainer from '../ui/Toast';
import { mockApi, renderView, takePendingHistoryReexecute } from './conversionViewFixture';
import type { HistoryRun } from '../history/RunList';

const filenameHistoryRun = (): HistoryRun => ({
  id: 42,
  run_type: 'conversion',
  timestamp: '2026-01-01T00:00:00',
  formato: 'JPEG',
  calidad: 95,
  ok_count: 1,
  err_count: 0,
  patron: '{codigo}_{seq}{ext}',
  files_json: JSON.stringify(['C:\\fotos\\4210502 (7).jpg']),
  options_json: JSON.stringify({
    destino: 'C:\\salida',
    sequence_mode: 'filename',
    use_filename_seq: true,
    usar_rename: true,
    conversion_enabled: true,
  }),
});

function renderPresets() {
  return render(
    <ToastProvider>
      <ConversionPresets currentConfig={{
        formato: 'WEBP', calidad: 80, resizeEnabled: false, resizeAncho: '', resizeAlto: '',
        keepExif: false, usarRename: false, patron: '', secuencia: 1, useFilenameSeq: true, namingMode: 'code_name',
      }} onLoadConfig={vi.fn()} />
      <ToastContainer />
    </ToastProvider>,
  );
}

describe('ConversionView history sequence_mode restore', () => {
  it.each([{ files_json: '{' }, { options_json: '[]' }])('does not run corrupt history (%#)', async (fields) => {
    takePendingHistoryReexecute.mockReturnValueOnce({ ...filenameHistoryRun(), ...fields });
    renderView();
    await waitFor(() => expect(takePendingHistoryReexecute).toHaveBeenCalled());
    expect(mockApi.preview).not.toHaveBeenCalled();
    expect(mockApi.startProcess).not.toHaveBeenCalled();
  });

  it('preserves unreadable presets', () => {
    const key = 'antares_conversion_presets';
    localStorage.setItem(key, '[null]');
    try {
      expect(renderPresets).toThrow(/configuraciones de conversión/);
      expect(localStorage.getItem(key)).toBe('[null]');
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('keeps the editor open after a failed write so it can be retried', async () => {
    renderPresets();
    fireEvent.click(screen.getByRole('button', { name: 'Configuración' }));
    fireEvent.click(await screen.findByText('+ Guardar actual'));
    const input = screen.getByPlaceholderText('Nombre del preset...');
    fireEvent.change(input, { target: { value: 'Prueba' } });
    const save = screen.getByRole('button', { name: 'Guardar configuración' });
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
    try {
      fireEvent.click(save);
      expect(await screen.findByText(/No se pudieron guardar las configuraciones/)).toBeVisible();
      expect(input).toHaveValue('Prueba');
      fireEvent.click(save);
      expect(localStorage.getItem('antares_conversion_presets')).toContain('Prueba');
    } finally {
      write.mockRestore();
      localStorage.removeItem('antares_conversion_presets');
    }
  });

  it('re-runs with sequence_mode filename (does not coerce to record)', async () => {
    takePendingHistoryReexecute.mockReturnValueOnce(filenameHistoryRun());
    mockApi.dialogDest.mockResolvedValue({ paths: ['C:\\salida'] });
    renderView();

    await waitFor(() => expect(takePendingHistoryReexecute).toHaveBeenCalled());
    await waitFor(() => expect(mockApi.preview).toHaveBeenCalledWith(
      expect.objectContaining({ sequence_mode: 'filename' }),
    ));

    fireEvent.click(screen.getByRole('button', { name: /Iniciar conversión/i }));
    await waitFor(() => expect(mockApi.startProcess).toHaveBeenCalledWith(
      expect.objectContaining({ sequence_mode: 'filename' }),
    ));
  });
});
