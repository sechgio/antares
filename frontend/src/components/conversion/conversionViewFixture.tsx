import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, vi } from 'vitest';
import { ToastProvider } from '../../hooks/useToast';
import ToastContainer from '../ui/Toast';
import { DialogProvider } from '../../hooks/useDialog';
import type { HistoryRun } from '../history/RunList';
import ConversionView from './ConversionView';

const mockApi = vi.hoisted(() => ({
  formats: vi.fn(),
  getFields: vi.fn(),
  getRenamePatterns: vi.fn(),
  getDbColumns: vi.fn(),
  dbParseMapping: vi.fn(),
  importExcel: vi.fn(),
  dialogFiles: vi.fn(),
  dialogDest: vi.fn(),
  dialogFolder: vi.fn(),
  preview: vi.fn(),
  startProcess: vi.fn(),
  getStatus: vi.fn(),
  cancelProcess: vi.fn(),
}));

const takePendingHistoryReexecute = vi.hoisted(() => vi.fn<() => HistoryRun | null>(() => null));

export { mockApi, takePendingHistoryReexecute };

vi.mock('../../api', () => ({ api: mockApi, onNotify: () => () => {} }));
vi.mock('../history/historyEvents', () => ({
  subscribeHistoryReexecute: () => () => {},
  takePendingHistoryReexecute,
}));

beforeEach(() => {
  mockApi.formats.mockResolvedValue({ formats: ['JPEG', 'PNG'] });
  mockApi.getFields.mockResolvedValue({ fields: [{ name: 'codigo', type: 'string', required: true, unique: false }] });
  mockApi.getRenamePatterns.mockResolvedValue({ patterns: [] });
  mockApi.getDbColumns.mockResolvedValue({ columns: [], records: [], total: 0 });
  mockApi.dialogFolder.mockResolvedValue({ paths: [] });
  mockApi.preview.mockResolvedValue({ preview: [] });
  mockApi.startProcess.mockResolvedValue({ started: true });
  mockApi.getStatus.mockResolvedValue({
    running: false,
    progress: 0,
    current_file: '',
    ok_count: 0,
    err_count: 0,
    logs: [],
  });
  mockApi.cancelProcess.mockResolvedValue({ cancelled: true });
});

export function renderView() {
  return render(
    <DialogProvider>
      <ToastProvider>
        <ConversionView />
        <ToastContainer />
      </ToastProvider>
    </DialogProvider>,
  );
}

export async function selectFiles(path: string, token?: string) {
  mockApi.dialogFiles.mockResolvedValueOnce({ paths: [path], ...(token && { file_tokens: [token] }) });
  renderView();
  if (vi.isFakeTimers()) {
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
  }
  await waitFor(() => expect(mockApi.getDbColumns).toHaveBeenCalled());
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Seleccionar archivos/i }));
  });
  await waitFor(() => expect(mockApi.dialogFiles).toHaveBeenCalled());
}
