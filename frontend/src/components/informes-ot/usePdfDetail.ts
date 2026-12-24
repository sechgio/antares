import { useLayoutEffect, useState, type RefObject } from 'react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { ensurePdfJs } from '../../lib/pdfjs';
import { safeBase64ToBytes } from '../formatos/base64';

export function previewPdf(data?: string) {
  if (data === undefined) return undefined;
  const bytes = safeBase64ToBytes(data);
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw new Error('PDF de vista previa inválido.');
  return new Blob([bytes], { type: 'application/pdf' });
}

function visibleArea(sheet: DOMRect, view: DOMRect) {
  if (!sheet.width || sheet.bottom <= view.top || sheet.top >= view.bottom) return;
  const left = Math.max(0, view.left - sheet.left - 96);
  const top = Math.max(0, view.top - sheet.top - 96);
  const width = Math.min(sheet.width, view.right - sheet.left + 96) - left;
  const height = Math.min(sheet.height, view.bottom - sheet.top + 96) - top;
  if (width <= 0 || height <= 0) return;
  const ratio = Math.min(Math.max(1.5, window.devicePixelRatio), Math.sqrt(16_000_000 / (width * height)));
  return { left, top, width, height, ratio };
}

function watchPdf(view: HTMLDivElement, pdf: PDFDocumentProxy, fail: (error: unknown) => void) {
  const papers = Array.from(view.querySelectorAll<HTMLElement>('.ot-paper'));
  if (pdf.numPages !== papers.length) throw new Error('Las páginas del PDF no coinciden con la vista previa.');
  const tasks = new Set<RenderTask>();
  let version = 0;
  let timer: number;
  async function paint(paper: HTMLElement, index: number, request: number) {
    const rect = paper.getBoundingClientRect();
    const area = visibleArea(rect, view.getBoundingClientRect());
    if (!area) {
      paper.querySelector('canvas')?.remove();
      return;
    }
    const page = await pdf.getPage(index + 1);
    if (request !== version) return;
    const { left, top, width, height, ratio } = area;
    const viewport = page.getViewport({ scale: (rect.width * ratio) / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * ratio);
    canvas.height = Math.ceil(height * ratio);
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, {
      left: `${(left / rect.width) * 100}%`,
      top: `${(top / rect.height) * 100}%`,
      width: `${(width / rect.width) * 100}%`,
      height: `${(height / rect.height) * 100}%`,
    });
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No se pudo dibujar el PDF.');
    const task = page.render({
      canvasContext: context,
      viewport,
      transform: [1, 0, 0, (rect.height * ratio) / viewport.height, -left * ratio, -top * ratio],
    });
    tasks.add(task);
    try {
      await task.promise;
      if (request !== version) return;
      paper.querySelector('canvas')?.remove();
      paper.append(canvas);
    } finally {
      tasks.delete(task);
    }
  }
  function stop() {
    version++;
    window.clearTimeout(timer);
    for (const task of tasks) task.cancel();
  }
  function schedule() {
    stop();
    const request = version;
    timer = window.setTimeout(() => {
      void Promise.all(papers.map((paper, index) => paint(paper, index, request))).catch((error) => {
        if (request === version) fail(error);
      });
    }, 65);
  }
  const observer = new ResizeObserver(schedule);
  observer.observe(view);
  for (const paper of papers) observer.observe(paper);
  view.addEventListener('scroll', schedule);
  schedule();
  return () => {
    stop();
    observer.disconnect();
    view.removeEventListener('scroll', schedule);
    for (const paper of papers) paper.querySelector('canvas')?.remove();
  };
}

export function usePdfDetail(ref: RefObject<HTMLDivElement | null>, source: Blob | undefined, expanded: boolean) {
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    setError('');
    const view = ref.current;
    if (!source || !view) return;
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    let stop: (() => void) | undefined;
    function fail(reason: unknown) {
      if (active) setError(`No se pudo ampliar el PDF. Se muestra la imagen de respaldo. ${String(reason)}`);
    }
    async function load(blob: Blob, container: HTMLDivElement) {
      const [pdfjs, data] = await Promise.all([ensurePdfJs(), blob.arrayBuffer()]);
      if (!active) return;
      task = pdfjs.getDocument({ data, isEvalSupported: false });
      const doc = await task.promise;
      if (active) stop = watchPdf(container, doc, fail);
    }
    void load(source, view).catch(fail);
    return () => {
      active = false;
      stop?.();
      void task?.destroy();
    };
  }, [ref, source, expanded]);
  return error;
}
