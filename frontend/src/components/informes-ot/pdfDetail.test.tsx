import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DocumentPreview } from './PagePreview';
import { previewPdf } from './usePdfDetail';

const getDocument = vi.hoisted(() => vi.fn());
vi.mock('../../lib/pdfjs', () => ({ ensurePdfJs: async () => ({ getDocument }) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  getDocument.mockReset();
});

const pages = ['inicio', 'detalle', 'fotos'];
const source = () => Object.assign(new Blob(), { arrayBuffer: async () => new ArrayBuffer(6) });

it('redibuja la zona visible del PDF al ampliar y libera el documento al cambiar de OT', async () => {
  const destroy = vi.fn();
  const draw = vi.fn(() => ({ promise: Promise.resolve() }));
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
    render: draw,
  };
  const getPage = vi.fn(async () => page);
  getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 3, getPage }), destroy });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  const { rerender } = render(<DocumentPreview pages={pages} pdf={source()} />);
  const view = screen.getByRole('region', { name: 'Documento A4' });
  vi.spyOn(view, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 800));
  const paper = view.querySelector('.ot-paper')!;
  const rect = vi.spyOn(paper, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 707));
  await waitFor(() => expect(paper.querySelector('canvas')?.width).toBe(750));
  expect(getPage).toHaveBeenCalledTimes(1);
  expect(getPage).toHaveBeenCalledWith(1);
  rect.mockReturnValue(new DOMRect(-200, -300, 2000, 2828));
  fireEvent.scroll(view);
  await waitFor(() => expect(draw).toHaveBeenCalledTimes(2));
  expect(draw).toHaveBeenLastCalledWith(
    expect.objectContaining({
      viewport: expect.objectContaining({ width: 3000 }),
      transform: [1, 0, 0, expect.any(Number), -156, -306],
    }),
  );
  expect(paper.querySelectorAll('canvas')).toHaveLength(1);
  expect(paper.querySelector('canvas')!.width).toBeLessThan(3000);
  rerender(<DocumentPreview pages={['a', 'b', 'c']} />);
  expect(destroy).toHaveBeenCalledOnce();
  expect(view.querySelector('canvas')).toBeNull();
  expect(screen.getByAltText('Página 1 del informe').getAttribute('src')).toBe('a');
});

it('mantiene las imágenes e indica el fallo de un PDF ilegible', async () => {
  expect(previewPdf(undefined)).toBeUndefined();
  expect(previewPdf(btoa('%PDF-1.7'))?.type).toBe('application/pdf');
  expect(() => previewPdf(btoa('dañado'))).toThrow(/inválido/);
  getDocument.mockImplementation(() => {
    throw new Error('Documento dañado');
  });
  render(<DocumentPreview pages={pages} pdf={source()} />);
  expect((await screen.findByRole('alert')).textContent).toContain('Documento dañado');
  expect(screen.getAllByRole('img')).toHaveLength(3);
});
