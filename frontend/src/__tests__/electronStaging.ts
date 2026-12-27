import { vi } from 'vitest';

export function stubElectronStaging() {
  let sequence = 0;
  const api = {
    fileStagedCreate: vi.fn(async () => ({ token: 'antares-staged_test' })),
    fileStagedAppend: vi.fn(async () => ({ bytesWritten: 1 })),
    fileStagedComplete: vi.fn(async () => ({ file_token: `antares-read_${++sequence}` })),
  };
  vi.stubGlobal('window', { electronAPI: api });
}
