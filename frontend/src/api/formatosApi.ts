import type { FormatInfo, VisualMapping } from '../types';
import { _invoke, _invokeInvalidating, cachedInvoke, invalidateApiCache } from './core';
import type { HtmlToPdfResponse } from './toolsApi';

export type FormatosGenerateResponse = HtmlToPdfResponse;

const BUILTIN_FORMAT_COUNT = 3;
let lastFormatCount = 0;

export function formatPlaceholderCount() {
  return lastFormatCount || BUILTIN_FORMAT_COUNT;
}

export const formatosApi = {
  formatosList: async () => {
    const result = await cachedInvoke('formatos_list', () => _invoke<{ formats: FormatInfo[] }>('formatos_list'));
    lastFormatCount = result.formats.length;
    return result;
  },
  formatosGenerate: (body: { format_id: string; desde: number; hasta: number; output_path?: string }) =>
    _invoke<FormatosGenerateResponse>('formatos_generate', body),
  formatosUpload: (body: { nombre: string; filename: string; content_b64: string; persisted?: boolean; filename_pattern?: string }) =>
    _invokeInvalidating<{ format: FormatInfo }>('formatos_upload', () => invalidateApiCache('formatos_list'), body),
  formatosDelete: (format_id: string) =>
    _invokeInvalidating<{ deleted_id: string | null }>('formatos_delete', () => invalidateApiCache('formatos_list'), { format_id }),
  formatosGetTemplate: (format_id: string) =>
    _invoke<{ pdf_base64: string; filename: string }>('formatos_get_template', { format_id }),
  formatosRenderTemplatePage: (body: { format_id: string; page_num?: number; max_width?: number }) =>
    _invoke<{
      image_base64: string;
      page_width: number;
      page_height: number;
      rendered_width?: number;
      mime_type: string;
    }>('formatos_render_template_page', body),
  formatosUpdateMapping: (format_id: string, mapping: VisualMapping) =>
    _invokeInvalidating<{ format: FormatInfo }>('formatos_update_mapping', () => invalidateApiCache('formatos_list'), { format_id, mapping }),
};
