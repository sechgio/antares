import type { HistoryRunRow } from '../components/history/runTypes';
import { AntaresAPIError, _invoke } from './core';

const historySaveStatus = (operation_id: string) => _invoke<{ id: number | null }>('history_save_status', { operation_id });

export const historyApi = {
  historyList: (body?: { limit?: number; offset?: number; run_type?: string; date_from?: string; date_to?: string }) => _invoke<{ runs: HistoryRunRow[] }>('history_list', body),
  historyGet: (id: number) => _invoke<{ run: HistoryRunRow }>('history_get', { id }),
  historyDelete: (id: number) => _invoke<{ deleted_id: number | null }>('history_delete', { id }),
  historyDeleteMany: (ids: number[]) => _invoke<{ deleted_count: number; requested: number }>('history_delete_many', { ids }),
  historySave: async (body: {
    files: string[];
    options: Record<string, unknown>;
    patron?: string;
    formato?: string;
    calidad?: number;
    resize?: string | null;
    ok_count?: number;
    err_count?: number;
    run_type: string;
    duration_ms?: number;
    operation_id?: string;
  }) => {
    const payload = { ...body, operation_id: body.operation_id ?? crypto.randomUUID() };
    try {
      return await _invoke<{ id: number }>('history_save', payload);
    } catch (err) {
      if (!(err instanceof AntaresAPIError) ||
          (err.category !== 'TIMEOUT' && err.message !== 'IPC timeout: history_save')) throw err;
      const receipt = await historySaveStatus(payload.operation_id).catch(() => { throw err; });
      if (Number.isSafeInteger(receipt?.id) && receipt.id !== null && receipt.id > 0) return { id: receipt.id };
      if (receipt?.id !== null) throw err;
      return _invoke<{ id: number }>('history_save', payload);
    }
  },
  historySaveStatus,
  historyExport: (body?: { ids?: number[]; limit?: number; run_type?: string }) => _invoke<{ csv: string; count: number; filename: string }>('history_export', body),
};
