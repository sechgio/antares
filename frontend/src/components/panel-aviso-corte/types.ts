import type { ImageAsset } from '../../types/imageAssets';

export type ExportMode = 'skip_empty' | 'include_empty';
type MatchStrategy = 'prefix' | 'contains' | 'exact' | 'regex';

export type LogoAsset = ImageAsset;
export type LocalImage = ImageAsset;

interface ExcelRow {
  [column: string]: string;
}

export interface ExcelSource {
  filename: string;
  columns: string[];
  normalizedColumns: string[];
  rows: ExcelRow[];
  warnings: string[];
  sourceId?: string;
}

export interface MatchRule {
  keyColumn: string;
  strategy: MatchStrategy;
  regexPattern?: string;
}

type PanelImageRefVM = PanelMatchImageRefResponse;

export interface PanelVM {
  cuadrante: string;
  fechaCorte: string;
  motivo: string;
  imagenes: PanelImageRefVM[];
  sourceRowIndex: number | null;
}

interface MatchSummary {
  totalRows: number;
  rowsWithImages: number;
  rowsWithoutImages: number;
  totalImages: number;
  matchedImages: number;
  unmatchedImages: number;
  unmatchedImageNames: string[];
  rowsWithoutImagesKeys: string[];
}

export interface MatchResult {
  panels: PanelVM[];
  summary: MatchSummary;
  warnings: string[];
}

export type HeaderFormState = Pick<PanelVM, 'cuadrante' | 'fechaCorte' | 'motivo'>;

interface PanelMatchImageRefResponse {
  filename: string;
  caption: string;
  position: number;
}

export interface PanelMatchPanelResponse {
  cuadrante: string;
  fecha_corte: string;
  motivo: string;
  imagenes: PanelMatchImageRefResponse[];
  source_row_index: number | null;
}

interface PanelMatchSummaryResponse {
  total_rows: number;
  rows_with_images: number;
  rows_without_images: number;
  total_images: number;
  matched_images: number;
  unmatched_images: number;
  unmatched_image_names: string[];
  rows_without_images_keys: string[];
}

export interface PanelMatchResponse {
  panels: PanelMatchPanelResponse[];
  summary: PanelMatchSummaryResponse;
  warnings: string[];
}
