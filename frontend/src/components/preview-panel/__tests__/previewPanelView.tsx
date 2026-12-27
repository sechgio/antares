import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { ToastProvider } from '../../../hooks/useToast';
import PreviewPanelView from '../PreviewPanelView';
import Toast from '../../ui/Toast';

const mockedApi = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('../../../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api')>();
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

vi.mock('../../../utils/stageFile', () => ({
  stageFileForIpc: vi.fn(async () => 'ft_test'),
}));

export function renderView() {
  return render(
    <ToastProvider>
      <PreviewPanelView />
      <Toast />
    </ToastProvider>,
  );
}

export function setupPreviewPanel() {
  localStorage.clear();
  const win = window as unknown as { electronAPI?: Record<string, unknown> };
  win.electronAPI = {
    ...(win.electronAPI || {}),
    fileStagedCreate: vi.fn(),
    fileStagedAppend: vi.fn(),
    fileStagedComplete: vi.fn(),
    onNotify: vi.fn(() => () => undefined),
  };
}
