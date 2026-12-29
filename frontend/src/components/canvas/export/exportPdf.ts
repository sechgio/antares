import { api } from '../../../api';
import { newId, type CanvasPage, type ExportColorMode, type CanvasDocument, type CanvasLayer } from '../types';
import { planMultiPageRender, renderMultiPageHtmlAsync } from '../runtime/planning';
import {
  mergeCanvasHtmlDocuments,
  resolveComponentVariantsForLayers,
  type FillContext,
} from '../runtime/renderHtml';
import { yieldToMain } from '../../../utils/async';

const YIELD_EVERY_CONTEXT = 2;

interface ExportCanvasPdfOptions {
  document: CanvasDocument;
  contexts: FillContext[];
  filename: string;
  outputPath?: string;
  returnBase64?: boolean;
  localImagePaths?: Record<string, string>;
  colorMode?: ExportColorMode;
  colorProfile?: string;
  dpi?: number;
  bleedMm?: number;
  showCropMarks?: boolean;
}

function expandCmykDocument(
  document: CanvasDocument,
  contexts: FillContext[],
): { document: CanvasDocument; contexts: FillContext[] } {
  const pages: Array<CanvasPage> = [];
  const layers: CanvasLayer[] = [];
  const paired: FillContext[] = [];
  let pageIndex = 0;

  for (const raw of contexts) {
    const ctx: FillContext = {
      data: raw.data ?? {},
      images: raw.images ?? [],
      logoLeft: raw.logoLeft ?? null,
      logoRight: raw.logoRight ?? null,
      imageMeta: raw.imageMeta,
    };
    const plan = planMultiPageRender(document, ctx);
    for (const { pageDoc, pageCtx } of plan) {
      pages.push({ id: newId(), name: `Página ${pageIndex + 1}` });
      const variantLayers = resolveComponentVariantsForLayers(pageDoc.layers, pageCtx.data);
      for (const layer of variantLayers) {
        layers.push({ ...layer, pageIndex });
      }
      paired.push(pageCtx);
      pageIndex += 1;
    }
  }

  return {
    document: { ...document, pages, layers },
    contexts: paired,
  };
}

export async function exportCanvasPdf(
  options: ExportCanvasPdfOptions,
): Promise<{ saved_path?: string; filename: string; pdf_base64?: string }> {
  const { prepareDocumentImagesForExport, serializeDocumentImages } = await import('../utils/imageBlobStore');
  const { serializeCanvasManifest } = await import('../import/pdfManifest');
  const mode = options.colorMode === 'cmyk' ? 'cmyk' : 'rgb';
  const manifestDocument = await serializeDocumentImages(options.document, {
    preferAssetRefs: true,
  });
  const document = await prepareDocumentImagesForExport(manifestDocument, { mode });
  const canvasManifestB64 = await serializeCanvasManifest(manifestDocument);

  if (options.colorMode === 'cmyk') {
    const expanded = expandCmykDocument(document, options.contexts);
    return api.canvasExportCmykPdf({
      document: expanded.document,
      contexts: expanded.contexts,
      pair_context_pages: true,
      color_profile: options.colorProfile || 'cmyk_iso_coated_v2',
      dpi: options.dpi || 300,
      bleed_mm: options.bleedMm || 0.0,
      show_crop_marks: !!options.showCropMarks,
      filename: options.filename,
      outputPath: options.outputPath,
      localImagePaths: options.localImagePaths,
      canvas_manifest_b64: canvasManifestB64,
    });
  }

  const htmlParts: string[] = [];
  for (let i = 0; i < options.contexts.length; i += 1) {
    htmlParts.push(await renderMultiPageHtmlAsync(document, options.contexts[i]));
    if (i > 0 && i % YIELD_EVERY_CONTEXT === 0) {
      await yieldToMain();
    }
  }
  const html = mergeCanvasHtmlDocuments(htmlParts);
  return api.htmlToPdf({
    html,
    filename: options.filename,
    return_base64: options.returnBase64,
    outputPath: options.outputPath,
    localImagePaths: options.localImagePaths,
    canvas_manifest_b64: canvasManifestB64,
  });
}
