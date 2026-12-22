import { _invoke } from './core';

export interface OtRow {
  row: number;
  revision: string;
  values: Record<string, string>;
  photos: number[];
  notes: string[];
  missing: string[];
  iso: string;
}

type Inputs = { template: string; cuadro: string; files: string[] };
type Selection = Inputs & { items: Pick<OtRow, 'row' | 'photos' | 'revision'>[] };
export interface OtStatus {
  id: string;
  running: boolean;
  progress: number;
  current_file: string;
  ok_count: number;
  result?: { errors?: string[]; error?: string; cancelled?: boolean; folder?: string; differences?: number };
}
export const otApi = {
  review: (inputs: Inputs) => _invoke<{ rows: OtRow[] }>('informes_ot_review', inputs),
  preview: (inputs: Selection) => _invoke<{ image: string }>('informes_ot_preview', inputs),
  start: (inputs: Selection & { output_folder: string; format: string; mode: string; zip: boolean; limit: number }) =>
    _invoke<{ started: boolean; job_id: string }>('informes_ot_start', inputs),
  status: (job_id: string) => _invoke<OtStatus>('process_status', { job_id }),
  cancel: (job_id: string) => _invoke<{ cancelled: boolean }>('process_cancel', { job_id }),
};
