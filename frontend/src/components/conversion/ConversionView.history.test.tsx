import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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

describe('ConversionView history sequence_mode restore', () => {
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
