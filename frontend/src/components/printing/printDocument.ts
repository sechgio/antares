import type { PDFDocumentLoadingTask } from 'pdfjs-dist';
import { api } from '../../api';
import { ensurePdfJs } from '../../lib/pdfjs';
import { base64ToBytes } from '../../utils/bytesToBase64';
import { notifyFailure } from '../../utils/notifyFailure';
import { stageFileForIpc } from '../../utils/stageFile';

export interface PrintJob {
  prepare: () => Promise<{ filename: string; pdf_base64?: string; file_token?: string } | undefined>;
}

export function parsePrintPages(input: string, total: number): number[] {
  const pages = new Set<number>();
  for (const part of input.split(',')) {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part.trim());
    if (!match) return [];
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end > total || start > end) return [];
    for (let page = start; page <= end; page++) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}

export async function preparePrintDocument(job: PrintJob, signal: AbortSignal) {
  let token: string | undefined;
  let loading: PDFDocumentLoadingTask | undefined;
  const release = () => {
    if (token) void api.fileTokenCleanup(token).catch(() => notifyFailure('No se pudo liberar el PDF temporal.'));
    if (loading) void loading.destroy().catch(() => notifyFailure('No se pudo cerrar la vista previa del PDF.'));
  };
  try {
    const result = await job.prepare();
    token = result?.file_token;
    signal.throwIfAborted();
    if (!result?.pdf_base64)
      throw new Error('No se recibió el PDF para la vista previa. Prueba a reducir el tamaño de las imágenes.');
    const bytes = base64ToBytes(result.pdf_base64);
    if (bytes.length > 100 * 1024 * 1024) throw new Error('El PDF supera el límite de impresión de 100 MiB.');
    const pdfjs = await ensurePdfJs();
    signal.throwIfAborted();
    if (!token) {
      const file = new File([bytes], result.filename, { type: 'application/pdf' });
      token = (await stageFileForIpc(file)) ?? undefined;
      if (!token) throw new Error('No se pudo preparar el PDF para la impresora.');
      signal.throwIfAborted();
    }
    loading = pdfjs.getDocument({ data: bytes, isEvalSupported: false });
    const pdf = await loading.promise;
    if (pdf.numPages > 200) throw new Error('El documento supera el límite de impresión de 200 páginas.');
    signal.throwIfAborted();
    return { pdf, token, filename: result.filename, release };
  } catch (error) {
    release();
    throw error;
  }
}
