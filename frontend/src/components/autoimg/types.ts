export type AutoImgTab = 'dashboard' | 'bdimg' | 'arrastre' | 'carpetas' | 'renombrar' | 'logs';

export interface ArrastreEntry {
  nis: string;
  sgio: string;
  motivo: string;
  fecha: string;
  observacion: string;
}

export interface AutoImgFolder {
  name: string;
  folder_id: string;
  activo: boolean;
  ultimo_scan: string;
  cant_archivos: number;
}

export interface AutoImgStatus {
  connected: boolean;
  sheetName?: string;
  sheetId?: string;
  sheetLinked?: boolean;
  lastSync?: string;
  autoSync: boolean;
  totalNis?: number;
  completos?: number;
  faltantes?: number;
  sobrantes?: number;
  sinSgio?: number;
  carpetasActivas?: number;
}

export type SyncMessage = { error?: string; result?: string };
export type Coverage = Pick<AutoImgStatus, 'completos' | 'faltantes' | 'sobrantes' | 'sinSgio'>;

export interface DriveFolderThumb {
  id: string;
  name: string;
  dataUrl: string | null;
}

export interface DriveVerifyResult {
  accessible: boolean;
  folder_id: string;
  name: string;
  image_count: number;
  has_more?: boolean;
  sample_files: string[];
}

export interface AutoImgFolderPreviewResponse {
  folder_id: string;
  thumbs: DriveFolderThumb[];
}

export interface AutoImgFoldersResponse {
  folders: AutoImgFolder[];
  cached?: boolean;
}

export interface AutoImgSyncFromSheetResponse {
  success: boolean;
  rows: string[][];
  arrastre?: ArrastreEntry[];
}

export interface AutoImgArrastreResponse {
  entries: ArrastreEntry[];
  cached?: boolean;
}

export interface AutoImgBootstrapResponse extends AutoImgStatus {
  folders: AutoImgFolder[];
  bdRows: string[][];
  logRows: string[][];
  arrastre: ArrastreEntry[];
  error?: string;
  error_code?: string;
  stale?: boolean;
  cached?: boolean;
}
