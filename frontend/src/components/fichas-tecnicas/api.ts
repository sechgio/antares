import { api } from '../../api';
import { createReportApi } from '../../api/reportApi';
import type { FichaTecnica, FichaTecnicaListItem } from './types';

export const fichasTecnicasApi = {
  ...createReportApi<FichaTecnica, FichaTecnicaListItem>(
    {
      list: api.fichasTecnicasList,
      get: api.fichasTecnicasGet,
      create: api.fichasTecnicasCreate,
      update: api.fichasTecnicasUpdate,
      delete: api.fichasTecnicasDelete,
      clear: api.fichasTecnicasClear,
      previewImport: (body) => api.reportImportPreview('fichas_tecnicas', body),
      importFile: api.fichasTecnicasImportFile,
    },
  ),
  renderHtml: (body: Omit<Parameters<typeof api.fichasTecnicasRenderHtml>[0], 'ficha'> & { ficha?: FichaTecnica }) => api.fichasTecnicasRenderHtml(body),
  renderConsolidatedHtml: (body?: Parameters<typeof api.fichasTecnicasRenderConsolidatedHtml>[0]) => api.fichasTecnicasRenderConsolidatedHtml(body),
  htmlToPdf: api.htmlToPdf,
};
