import { api } from '../../api';
import { createReportApi } from '../../api/reportApi';
import type { TechnicalReport, TechnicalReportListItem } from './types';

export const technicalReportsApi = {
  ...createReportApi<TechnicalReport, TechnicalReportListItem>(
    {
      list: api.technicalReportsList,
      get: api.technicalReportsGet,
      create: api.technicalReportsCreate,
      update: api.technicalReportsUpdate,
      delete: api.technicalReportsDelete,
      clear: api.technicalReportsClear,
      previewImport: (body) => api.reportImportPreview('technical_reports', body),
      importFile: api.technicalReportsImportFile,
    },
  ),
  renderHtml: (body: Omit<Parameters<typeof api.technicalReportsRenderHtml>[0], 'report'> & { report?: TechnicalReport }) =>
    api.technicalReportsRenderHtml(body),
  renderConsolidatedHtml: (body: NonNullable<Parameters<typeof api.technicalReportsRenderConsolidatedHtml>[0]>) =>
    api.technicalReportsRenderConsolidatedHtml(body),
  htmlToPdf: api.htmlToPdf,
};
