import type { PdfQuality } from '../../utils/pdfAssets';
import type { PdfExportScope } from './pdfExport';
import { REPORT_FIELDS } from './constants';

export const REPORT_RECIPE_KEY = 'antares:report-generator:recipe:v1';
const RECIPE_ERROR = 'No se reconoce esta configuración guardada. Se conserva la copia original.';

export interface ReportRecipe {
  version: 1;
  template: string | null;
  mappings: Record<string, string>;
  idColumn: string;
  requiresImages: boolean;
  exportScope: PdfExportScope;
  pdfQuality: PdfQuality;
}

function isSelection(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 240 && !/[\u0000-\u001f]/.test(value);
}

function isTemplate(value: unknown): value is string | null {
  return value === null || (isSelection(value) && !/[\\/:]/.test(value) && /\.html?$/i.test(value));
}

function allowedRole(id: string): boolean {
  return REPORT_FIELDS.some((field) => field.id === id) || /^custom_\d{1,16}$/.test(id);
}

export function readReportRecipe(value: unknown): ReportRecipe {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(RECIPE_ERROR);
  const { version, template, mappings, idColumn, requiresImages, exportScope, pdfQuality } = value as Record<
    string,
    unknown
  >;
  if (
    version !== 1 ||
    !isTemplate(template) ||
    !isSelection(idColumn) ||
    typeof requiresImages !== 'boolean' ||
    (exportScope !== 'single' && exportScope !== 'all') ||
    (pdfQuality !== 'max' && pdfQuality !== 'high' && pdfQuality !== 'low') ||
    typeof mappings !== 'object' ||
    mappings === null ||
    Array.isArray(mappings)
  ) {
    throw new Error(RECIPE_ERROR);
  }

  const selections = Object.entries(mappings);
  if (selections.length > 100 || selections.some(([role, heading]) => !allowedRole(role) || !isSelection(heading))) {
    throw new Error(RECIPE_ERROR);
  }
  return {
    version,
    template,
    idColumn,
    requiresImages,
    exportScope,
    pdfQuality,
    mappings: Object.fromEntries(selections),
  };
}

export function reconcileReportRecipe(headers: readonly string[], recipe: Pick<ReportRecipe, 'mappings' | 'idColumn'>) {
  const available = new Set(headers);
  const referenced = new Set([recipe.idColumn, ...Object.values(recipe.mappings)].filter(Boolean));
  return {
    headingsToReview: [...referenced].filter((header) => !available.has(header)),
    idColumn: available.has(recipe.idColumn) ? recipe.idColumn : '',
    mappings: Object.fromEntries(Object.entries(recipe.mappings).filter(([, heading]) => available.has(heading))),
  };
}
