export interface ReportListEnvelope<TListItem = unknown> {
  items?: TListItem[];
  total?: number;
}

export interface ReportItemEnvelope<TReport> {
  item?: TReport;
}

export interface ReportImportPreview {
  valid: number;
  discarded: number;
  existing: number;
}

export interface ReportImportEnvelope {
  success?: boolean;
  message?: string;
  deleted_count?: number;
  imported_count: number;
  total_rows_in_file?: number;
}

export interface ReportImportBody {
  filename: string;
  content_b64: string;
}

export interface ReportImportOptions extends ReportImportBody {
  plantilla?: string;
}

interface ReportApiSpec<TReport> {
  list: (params: { summary: boolean }) => Promise<ReportListEnvelope>;
  get: (id: string) => Promise<ReportItemEnvelope<TReport>>;
  create: (item?: Partial<TReport>) => Promise<ReportItemEnvelope<TReport>>;
  update: (id: string, item: Partial<TReport>) => Promise<ReportItemEnvelope<TReport>>;
  delete: (id: string) => Promise<unknown>;
  clear: () => Promise<unknown>;
  previewImport: (params: ReportImportOptions) => Promise<ReportImportPreview>;
  importFile: (params: ReportImportBody) => Promise<ReportImportEnvelope>;
}

interface ReportListResult<TListItem> {
  reports: TListItem[];
  total?: number;
}

export function createReportApi<TReport, TListItem>(
  spec: ReportApiSpec<TReport>,
) {
  return {
    list: async (summary = true): Promise<ReportListResult<TListItem>> => {
      const result = await spec.list({ summary });
      const reports = (result.items ?? []) as TListItem[];
      return typeof result.total === 'number' ? { reports, total: result.total } : { reports };
    },
    get: async (id: string) => (await spec.get(id)).item as TReport,
    create: async (item?: Partial<TReport>) => (await spec.create(item)).item as TReport,
    update: async (id: string, item: TReport) => (await spec.update(id, item)).item as TReport,
    delete: (id: string) => spec.delete(id),
    clear: () => spec.clear(),
    previewImport: (filename: string, content_b64: string, extra?: Record<string, unknown>) =>
      spec.previewImport({ ...(extra ?? {}), filename, content_b64 }),
    importFile: (filename: string, content_b64: string, extra?: Record<string, unknown>) =>
      spec.importFile({ ...(extra ?? {}), filename, content_b64 }),
  };
}
