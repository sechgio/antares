import type { FichaTecnica, FichaTecnicaListItem } from '../components/fichas-tecnicas/types';
import type { InformeV2, InformeV2ListItem } from '../components/informes-v2/types';
import type { TechnicalReport, TechnicalReportListItem } from '../components/technical-reports/types';
import { _invoke } from './core';
import type { ReportImportEnvelope, ReportImportPreview, ReportItemEnvelope, ReportListEnvelope, ReportImportBody, ReportImportOptions } from './reportApi';

interface ReportLogos {
  logo_left?: string | null;
  logo_right?: string | null;
}

interface RenderBody extends ReportLogos {
  id?: string;
}

interface ConsolidatedBody extends ReportLogos {
  report_ids?: string[];
}

export type ReportImage = { path: string; name?: string };
type DeleteResult = { success: boolean; deleted_id: string };
type ClearResult = { success: boolean; deleted_count: number; message: string };
type RenderResult = { html: string; filename: string };
type ConsolidatedResult = RenderResult & { count: number };

export interface TechnicalReportsListBody {
  cs?: string;
  contratista?: string;
  status?: string;
  summary?: boolean;
}

export type TechnicalReportsImportBody = ReportImportBody;

export interface TechnicalReportsRenderBody extends RenderBody {
  report?: Partial<TechnicalReport>;
}

export interface InformesV2ListBody {
  q?: string;
  status?: string;
  summary?: boolean;
}

export type InformesV2ImportBody = ReportImportOptions;

export interface InformesV2RenderBody extends RenderBody {
  report?: Partial<InformeV2>;
  images?: Array<ReportImage>;
}

export interface FichasTecnicasListBody {
  cliente?: string;
  distrito?: string;
  status?: string;
  summary?: boolean;
}

export type FichasTecnicasImportBody = ReportImportBody;

export interface FichasTecnicasRenderBody extends RenderBody {
  ficha?: Partial<FichaTecnica>;
  template?: boolean;
}

export const reportsApi = {
  reportImportPreview: (kind: 'technical_reports' | 'informes_v2' | 'fichas_tecnicas', body: InformesV2ImportBody) =>
    _invoke<ReportImportPreview>('report_import_preview', { ...body, kind }),
  technicalReportsList: (body?: TechnicalReportsListBody) =>
    _invoke<ReportListEnvelope<TechnicalReportListItem | TechnicalReport>>('technical_reports_list', body),
  technicalReportsGet: (id: string) =>
    _invoke<ReportItemEnvelope<TechnicalReport>>('technical_reports_get', { id }),
  technicalReportsCreate: (report?: Partial<TechnicalReport>) =>
    _invoke<ReportItemEnvelope<TechnicalReport>>('technical_reports_create', report ? { report } : {}),
  technicalReportsUpdate: (id: string, report: Partial<TechnicalReport>) =>
    _invoke<ReportItemEnvelope<TechnicalReport>>('technical_reports_update', { id, report }),
  technicalReportsDelete: (id: string) =>
    _invoke<DeleteResult>('technical_reports_delete', { id }),
  technicalReportsClear: () =>
    _invoke<ClearResult>('technical_reports_clear'),
  technicalReportsImportFile: (body: TechnicalReportsImportBody) =>
    _invoke<ReportImportEnvelope>('technical_reports_import_file', body),
  technicalReportsRenderHtml: (body: TechnicalReportsRenderBody) =>
    _invoke<RenderResult>('technical_reports_render_html', body),
  technicalReportsRenderConsolidatedHtml: (body?: ConsolidatedBody) =>
    _invoke<ConsolidatedResult>('technical_reports_render_consolidated_html', body),

  informesV2List: (body?: InformesV2ListBody) =>
    _invoke<ReportListEnvelope<InformeV2ListItem | InformeV2>>('informes_v2_list', body),
  informesV2Get: (id: string) =>
    _invoke<ReportItemEnvelope<InformeV2>>('informes_v2_get', { id }),
  informesV2Create: (report?: Partial<InformeV2>) =>
    _invoke<ReportItemEnvelope<InformeV2>>('informes_v2_create', report ? { report } : {}),
  informesV2Update: (id: string, report: Partial<InformeV2>) =>
    _invoke<ReportItemEnvelope<InformeV2>>('informes_v2_update', { id, report }),
  informesV2Delete: (id: string) =>
    _invoke<DeleteResult>('informes_v2_delete', { id }),
  informesV2Clear: () =>
    _invoke<ClearResult>('informes_v2_clear'),
  informesV2ImportFile: (body: InformesV2ImportBody) =>
    _invoke<ReportImportEnvelope>('informes_v2_import_file', body),
  informesV2DownloadTemplate: (plantilla?: string) =>
    _invoke<{ filename: string; content_b64: string; mime: string }>(
      'informes_v2_download_template',
      plantilla ? { plantilla } : undefined,
    ),
  informesV2RenderHtml: (body: InformesV2RenderBody) =>
    _invoke<RenderResult>('informes_v2_render_html', body),
  informesV2RenderConsolidatedHtml: (body?: ConsolidatedBody & { images_by_id?: Record<string, ReportImage[]> }) =>
    _invoke<ConsolidatedResult>('informes_v2_render_consolidated_html', body),

  fichasTecnicasList: (body?: FichasTecnicasListBody) =>
    _invoke<ReportListEnvelope<FichaTecnicaListItem | FichaTecnica>>('fichas_tecnicas_list', body),
  fichasTecnicasGet: (id: string) =>
    _invoke<ReportItemEnvelope<FichaTecnica>>('fichas_tecnicas_get', { id }),
  fichasTecnicasCreate: (ficha?: Partial<FichaTecnica>) =>
    _invoke<ReportItemEnvelope<FichaTecnica>>('fichas_tecnicas_create', ficha ? { ficha } : {}),
  fichasTecnicasUpdate: (id: string, ficha: Partial<FichaTecnica>) =>
    _invoke<ReportItemEnvelope<FichaTecnica>>('fichas_tecnicas_update', { id, ficha }),
  fichasTecnicasDelete: (id: string) =>
    _invoke<DeleteResult>('fichas_tecnicas_delete', { id }),
  fichasTecnicasClear: () =>
    _invoke<ClearResult>('fichas_tecnicas_clear'),
  fichasTecnicasImportFile: (body: FichasTecnicasImportBody) =>
    _invoke<ReportImportEnvelope>('fichas_tecnicas_import_file', body),
  fichasTecnicasRenderHtml: (body: FichasTecnicasRenderBody) =>
    _invoke<RenderResult>('fichas_tecnicas_render_html', body),
  fichasTecnicasRenderConsolidatedHtml: (body?: ReportLogos & { ficha_ids?: string[] }) =>
    _invoke<ConsolidatedResult>('fichas_tecnicas_render_consolidated_html', body),
};
