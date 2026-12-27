import type { DocumentLogos, RenderedDocumentResponse } from '../utils/deliverRenderedDocument';
import { _invoke } from './core';

export const evidenciaVolanteoApi = {
  evidenciaVolanteoRender: (body: {
    title: string;
    cuadrante: string;
    cuadrante_label?: string;
    show_cuadrante_label?: boolean;
    pages: Array<{ cuadrante?: string; images: Array<{ filename: string; position: number }> }>;
    logos: DocumentLogos;
    images?: Record<string, string>;
    image_paths?: Record<string, string>;
    html?: string;
    format?: string;
    output_path?: string;
  }) => _invoke<RenderedDocumentResponse>('evidencia_volanteo_render', body),
};
