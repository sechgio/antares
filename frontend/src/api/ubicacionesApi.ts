import { _invoke } from './core';

interface UbicacionManualData {
  cod_componente: string;
  lat: number | string;
  lon: number | string;
  direccion?: string;
  localidad?: string;
  distrito?: string;
}

interface UbicacionesParams {
  excelPath: string | null;
  formato: string;
  provider?: string;
  api_key?: string;
  zoom?: number;
  customStyles?: Record<string, unknown>;
  manualData?: UbicacionManualData;
  geocode?: boolean;
  geocodeCountry?: string;
}

export interface PreviewUbicacionParams extends UbicacionesParams {
  rowIndex: number;
  recomposeOnly?: boolean;
}

interface UbicacionDetails extends Required<Pick<UbicacionManualData,
  'cod_componente' | 'direccion' | 'localidad' | 'distrito'
>> {
  lat: number;
  lon: number;
}

interface PreviewUbicacionData extends Omit<UbicacionDetails, 'lat' | 'lon'> {
  image: string;
  image_path?: string;
  datos: UbicacionDetails;
  row_index: number;
  total_filas: number;
  formato: string;
}

export type PreviewUbicacionResponse = PreviewUbicacionData;

export interface GenerarUbicacionesParams extends UbicacionesParams {
  outputDir: string;
  consolidado: boolean;
}

interface UbicacionesKeys {
  keys: Record<string, string>;
  configured?: Record<string, boolean>;
  storage_confidential?: boolean;
}

export interface GenerarUbicacionesData {
  generados: number;
  fallidos: number;
  omitidasSinCoordenadas?: number;
  outputDir: string;
  consolidado: boolean;
  consolidatedPath: string | null;
  geocodificados?: number;
  geocodeFailures?: Array<{
    cod_componente: string;
    motivo: 'missing_address' | 'not_found';
  }>;
}

export type GenerarUbicacionesResponse = GenerarUbicacionesData;

export const ubicacionesApi = {
  previewUbicacion: (body: PreviewUbicacionParams) => _invoke<PreviewUbicacionResponse>('preview_ubicacion', body),
  generarUbicaciones: (body: GenerarUbicacionesParams) => _invoke<GenerarUbicacionesResponse>('generar_ubicaciones', body),
  ubicacionesKeysGet: () =>
    _invoke<UbicacionesKeys>('ubicaciones_keys_get'),
  ubicacionesKeysSet: (keys: Record<string, string>) =>
    _invoke<UbicacionesKeys>('ubicaciones_keys_set', { keys }),
};

export interface UbicacionesBatchRow {
  sheet: string;
  row: number;
  code: string;
  codeId: string;
  fingerprint: string;
  state: 'ready' | 'geocode' | 'omitted' | 'written' | 'failed';
  reason: string | null;
  filename: string | null;
  pdfReceipt: string | null;
  page: number | null;
}

export interface UbicacionesBatchReview {
  batchRevision: string;
  batchHeaders: string[];
  batchRows: UbicacionesBatchRow[];
}

interface BatchSelection extends Pick<UbicacionesBatchRow, 'sheet' | 'row' | 'codeId' | 'fingerprint'> {
  selected: boolean;
}

export const ubicacionesBatchApi = {
  review: (excelPath: string, geocode: boolean, geocodeCountry: string) =>
    _invoke<UbicacionesBatchReview>('generar_ubicaciones', {
      excelPath, geocode, geocodeCountry, batch: { action: 'review' },
    }),
  generate: (body: GenerarUbicacionesParams, rows: BatchSelection[], revision?: string) =>
    _invoke<GenerarUbicacionesResponse & { batchRows: UbicacionesBatchRow[] }>('generar_ubicaciones', {
      ...body, batch: { action: revision === undefined ? 'retry' : 'generate', rows, revision },
    }),
  open: (outputDir: string, pdfReceipt: string) =>
    _invoke<{ filename: string; pdfBase64: string }>('generar_ubicaciones', {
      outputDir, batch: { action: 'open', pdfReceipt },
    }),
};
