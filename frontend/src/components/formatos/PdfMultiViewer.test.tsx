import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PdfMultiViewer from './PdfMultiViewer';

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock('../../lib/pdfjs', () => ({ ensurePdfJs: async () => ({ getDocument }) }));

type ObserverCallback = (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
let observerCallback: ObserverCallback | null = null;
const observed: Element[] = [];

beforeEach(() => {
  observed.length = 0;
  vi.spyOn(Blob.prototype, 'arrayBuffer').mockResolvedValue(new Uint8Array([1]).buffer);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: ObserverCallback) {
        observerCallback = cb;
      }
      observe(node: Element) {
        observed.push(node);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  let n = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:page-${++n}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: vi.fn(),
    fillStyle: '',
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb) {
    cb(new Blob(['jpg']));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('renderiza solo las páginas visibles y deja las demás como hojas en blanco', async () => {
  const render3 = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  const getPage = vi.fn(async () => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
    render: render3,
  }));
  getDocument.mockReturnValue({
    promise: Promise.resolve({ numPages: 3, destroy: vi.fn(async () => {}), getPage }),
  });

  render(<PdfMultiViewer blob={new Blob(['%PDF'])} desde={10} total={3} padLen={3} zoom={100} />);

  await waitFor(() => expect(observed).toHaveLength(3));
  expect(screen.getByText('010')).toBeInTheDocument();
  expect(screen.getByText('012')).toBeInTheDocument();

  act(() => observerCallback!([{ target: observed[1], isIntersecting: true }]));

  expect(await screen.findByAltText('Página 2')).toBeInTheDocument();
  expect(render3).toHaveBeenCalledTimes(1);
  expect(screen.queryByAltText('Página 1')).toBeNull();
  expect(screen.queryByAltText('Página 3')).toBeNull();
});

it('vuelve a renderizar con más resolución al subir el zoom, sin perder la imagen', async () => {
  const scales: number[] = [];
  const getPage = vi.fn(async () => ({
    getViewport: ({ scale }: { scale: number }) => {
      return { width: 595 * scale, height: 842 * scale };
    },
    render: vi.fn(({ viewport }: { viewport: { width: number } }) => {
      scales.push(viewport.width / 595);
      return { promise: Promise.resolve(), cancel: vi.fn() };
    }),
  }));
  getDocument.mockReturnValue({
    promise: Promise.resolve({ numPages: 1, destroy: vi.fn(async () => {}), getPage }),
  });
  const blob = new Blob(['%PDF']);

  const { rerender } = render(<PdfMultiViewer blob={blob} desde={1} total={1} padLen={3} zoom={50} />);
  await waitFor(() => expect(observed).toHaveLength(1));
  act(() => observerCallback!([{ target: observed[0], isIntersecting: true }]));
  const firstImage = await screen.findByAltText('Página 1');
  expect(scales).toHaveLength(1);

  rerender(<PdfMultiViewer blob={blob} desde={1} total={1} padLen={3} zoom={100} />);
  await waitFor(() => expect(scales).toHaveLength(2));
  expect(scales[1]).toBeCloseTo(scales[0] * 2);
  await waitFor(() => expect(screen.getByAltText('Página 1')).toHaveAttribute('src', 'blob:page-2'));
  expect(firstImage).toBe(screen.getByAltText('Página 1'));

  rerender(<PdfMultiViewer blob={blob} desde={1} total={1} padLen={3} zoom={300} />);
  await waitFor(() => expect(scales).toHaveLength(3));
  expect(scales[2]).toBeCloseTo(scales[0] * 6);

  vi.useFakeTimers();
  rerender(<PdfMultiViewer blob={blob} desde={1} total={1} padLen={3} zoom={60} />);
  await act(() => vi.runOnlyPendingTimersAsync());
  expect(scales).toHaveLength(3);
});
