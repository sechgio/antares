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

export type LocalTemplate = { token: string; name: string; expiresAt: number };
export type OtInputs = { template: string | LocalTemplate; cuadro: string; files: string[] };
async function defaultTemplate() {
  return (await _invoke<{ template: LocalTemplate | null }>('informes_ot_default_template', {})).template;
}
async function resolveInputs(inputs: OtInputs) {
  const { template } = inputs;
  if (typeof template === 'string') return inputs;
  const local = Date.now() + 5000 < template.expiresAt ? template : await defaultTemplate();
  if (!local) throw new Error('La plantilla predeterminada ya no está disponible. Selecciona otro Excel.');
  return { ...inputs, template: local.token };
}
type Selection = OtInputs & { items: Pick<OtRow, 'row' | 'photos' | 'revision'>[] };
export interface OtStatus {
  id: string;
  running: boolean;
  progress: number;
  current_file: string;
  ok_count: number;
  result?: { errors?: string[]; error?: string; cancelled?: boolean; folder?: string; differences?: number };
}
export const otApi = {
  defaultTemplate,
  fullscreen: (enabled: boolean) => _invoke<{ fullscreen: boolean }>('informes_ot_fullscreen', { enabled }),
  review: async (inputs: OtInputs) => _invoke<{ rows: OtRow[] }>('informes_ot_review', await resolveInputs(inputs)),
  preview: async (inputs: Selection & { full_document?: boolean; pdf_preview?: boolean }) =>
    _invoke<{ image: string; first_pages?: [string, string]; pdf_base64?: string }>(
      'informes_ot_preview',
      await resolveInputs(inputs),
    ),
  start: async (
    inputs: Selection & {
      output_folder: string;
      format: string;
      mode: string;
      zip: boolean;
      limit: number;
      live_preview?: boolean;
      pdf_preview?: boolean;
    },
  ) => _invoke<{ started: boolean; job_id: string }>('informes_ot_start', await resolveInputs(inputs)),
  status: (job_id: string) => _invoke<OtStatus>('process_status', { job_id }),
  cancel: (job_id: string) => _invoke<{ cancelled: boolean }>('process_cancel', { job_id }),
};
