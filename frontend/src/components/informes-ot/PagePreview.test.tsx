import './setupDialog';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import PagePreview, { DocumentPreview } from './PagePreview';
import { otApi, type OtRow } from '../../api/informesOtApi';
import { useReportPreview } from './useReportPreview';
import * as thumbnails from '../../utils/localThumb';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const sources = { template: 'base.xlsx', cuadro: 'lote.xlsx', files: ['a.jpg', 'b.jpg'] };
const report = (row: number): OtRow => ({
  row,
  revision: 'r',
  values: { OT: String(row) },
  photos: [],
  missing: [],
  notes: [],
  iso: '',
});
function Batch({
  row,
  rows,
  inputs = sources,
  paused = false,
  next,
}: {
  row: OtRow;
  rows: OtRow[];
  inputs?: typeof sources;
  paused?: boolean;
  next?: OtRow;
}) {
  const reports = useReportPreview(inputs, rows, row, paused, next);
  return <PagePreview sources={inputs} row={row} reports={reports} zoom="" close={vi.fn()} />;
}
const view = (row: OtRow, rows = [row], inputs = sources) => <Batch row={row} rows={rows} inputs={inputs} />;
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const firstPage = () => screen.getByAltText('Página 1 del informe').getAttribute('src');

it('prepara la siguiente OT visible y permite avanzar y volver sin esperar a Excel', async () => {
  vi.useFakeTimers();
  const preview = vi.spyOn(otApi, 'preview').mockImplementation(async ({ items }) => ({
    first_pages: [String(items[0].row), 'detalle'],
    image: 'fotos',
  }));
  const a = report(7);
  const b = report(12);
  const { rerender } = render(<Batch row={a} rows={[a, report(8), b]} next={b} />);
  expect(preview).toHaveBeenCalledTimes(1);
  await advance(100);
  expect(firstPage()).toBe('7');
  expect(preview).toHaveBeenCalledTimes(1);
  await advance(300);
  expect(firstPage()).toBe('7');
  expect(preview).toHaveBeenCalledTimes(2);
  const rows = [a, report(8), b];
  rerender(view(b, rows));
  expect(firstPage()).toBe('12');
  await advance(100);
  rerender(view(a, rows));
  expect(firstPage()).toBe('7');
  await advance(400);
  expect(preview.mock.calls.map(([request]) => request.items[0].row)).toEqual([7, 12, 8]);
});

it('precarga todo el lote sin descartar las primeras vistas al superar doce informes', async () => {
  vi.useFakeTimers();
  const preview = vi.spyOn(otApi, 'preview').mockImplementation(async ({ items }) => ({
    first_pages: [String(items[0].row), 'detalle'],
    image: 'fotos',
  }));
  const rows = Array.from({ length: 46 }, (_, i) => report(i + 1));
  const { rerender } = render(view(rows[0], rows));
  for (const _row of rows) await advance(300);
  expect(preview).toHaveBeenCalledTimes(46);
  expect(screen.queryByText(/de 46 listas/)).toBeNull();
  for (const row of [rows[45], rows[1], rows[23], rows[0]]) {
    rerender(view(row, rows));
    expect(firstPage()).toBe(String(row.row));
    await advance(300);
  }
  expect(preview).toHaveBeenCalledTimes(46);
});

it('pausa la cola durante la exportación, sigue tras un error y solo reintenta la OT fallida', async () => {
  vi.useFakeTimers();
  const ok = { first_pages: ['inicio', 'detalle'] as [string, string], image: 'fotos' };
  const preview = vi
    .spyOn(otApi, 'preview')
    .mockResolvedValueOnce(ok)
    .mockRejectedValueOnce(new Error('Falló la segunda OT'))
    .mockResolvedValue(ok);
  const rows = [report(7), report(8), report(9)];
  const { rerender } = render(view(rows[0], rows));
  await advance(100);
  rerender(<Batch row={rows[0]} rows={rows} paused />);
  await advance(500);
  expect(preview).toHaveBeenCalledTimes(1);
  rerender(view(rows[0], rows));
  await advance(300);
  await advance(100);
  expect(screen.getByText(/2 de 3 listas.*1 con error/)).toBeTruthy();
  rerender(view(rows[1], rows));
  expect(screen.getByRole('alert').textContent).toContain('Falló la segunda OT');
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await advance(100);
  expect(firstPage()).toBe('inicio');
  expect(screen.queryByText(/con error/)).toBeNull();
  expect(preview.mock.calls.map(([request]) => request.items[0].row)).toEqual([7, 8, 9, 8]);
});

it('libera las páginas al sustituir el cuadro y descarta las que llegan tarde del lote anterior', async () => {
  vi.useFakeTimers();
  let n = 0;
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:' + ++n, revokeObjectURL });
  const image = 'data:image/png;base64,AA==';
  const ok = { first_pages: [image, image] as [string, string], image };
  let finish!: (value: typeof ok) => void;
  vi.spyOn(otApi, 'preview')
    .mockResolvedValueOnce(ok)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(ok);
  const rows = [report(1), report(2), report(3)];
  const { rerender, unmount } = render(view(rows[0], rows));
  await advance(100);
  expect(firstPage()).toBe('blob:1');
  await advance(300);
  rerender(view(rows[0], [rows[0]], { ...sources, cuadro: 'nuevo.xlsx' }));
  expect(revokeObjectURL).toHaveBeenCalledTimes(3);
  await advance(100);
  expect(firstPage()).toBe('blob:4');
  await act(async () => {
    finish(ok);
  });
  expect(firstPage()).toBe('blob:4');
  expect(revokeObjectURL).toHaveBeenCalledTimes(6);
  unmount();
  expect(new Set(revokeObjectURL.mock.calls.flat()).size).toBe(9);
});

it('comparte la carga en curso y da prioridad a la última OT seleccionada', async () => {
  vi.useFakeTimers();
  let finish!: (result: { image: string; first_pages: [string, string] }) => void;
  const preview = vi
    .spyOn(otApi, 'preview')
    .mockResolvedValueOnce({ first_pages: ['7', 'detalle'], image: 'fotos' })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({ first_pages: ['10', 'detalle'], image: 'fotos' });
  const b = report(8);
  const rows = [report(7), b, report(9), report(10)];
  const { rerender } = render(view(rows[0], rows));
  await advance(100);
  await advance(300);
  rerender(view(b, rows));
  await advance(100);
  rerender(view(rows[2], rows));
  await advance(100);
  rerender(view(rows[3], rows));
  await advance(100);
  expect(screen.queryByAltText('Página 1 del informe')).toBeNull();
  await act(async () => {
    finish({ first_pages: ['8', 'detalle'], image: 'fotos' });
  });
  await advance(65);
  expect(firstPage()).toBe('10');
  expect(preview.mock.calls.map(([request]) => request.items[0].row)).toEqual([7, 8, 10]);
  rerender(view(b, rows));
  expect(firstPage()).toBe('8');
});

it('renueva las tres páginas al reordenar fotos, cambiar la revisión o recargar el cuadro', async () => {
  vi.useFakeTimers();
  vi.spyOn(thumbnails, 'getLocalThumbnail').mockResolvedValue('miniatura');
  const preview = vi.spyOn(otApi, 'preview').mockResolvedValue({ first_pages: ['inicio', 'detalle'], image: 'fotos' });
  const a = { ...report(7), photos: [0, 1] };
  const b = { ...a, photos: [1, 0] };
  const c = { ...b, revision: 'r2' };
  const { rerender } = render(view(a));
  await advance(100);
  for (const page of [view(b), view(c), view(c, undefined, { ...sources })]) {
    rerender(page);
    expect(screen.queryByAltText('Página 1 del informe')).toBeNull();
    await advance(100);
    expect(firstPage()).toBe('inicio');
  }
  expect(preview).toHaveBeenCalledTimes(4);
});

it('identifica cada página por su nombre y mantiene una única selección al avanzar y volver', () => {
  render(<DocumentPreview pages={['inicio', 'detalle', 'fotos']} />);
  const pages = within(screen.getByRole('group', { name: 'Páginas del informe' }));
  for (const name of ['Página 2', 'Página 3', 'Página 1']) {
    const button = pages.getByRole('button', { name });
    fireEvent.click(button);
    expect(pages.getByRole('button', { pressed: true })).toBe(button);
  }
});

it('descarta una página tardía, muestra el error de la OT activa y permite reintentar', async () => {
  let finish!: (result: { image: string }) => void;
  const first = new Promise<{ image: string }>((resolve) => {
    finish = resolve;
  });
  const preview = vi
    .spyOn(otApi, 'preview')
    .mockReturnValueOnce(first)
    .mockRejectedValueOnce(new Error('Excel no disponible'))
    .mockResolvedValueOnce({ image: 'pagina-8' });
  const rows = [report(7), report(8)];
  const page = (row: number) => view(rows[row - 7], rows);
  const { rerender } = render(page(7));
  await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
  rerender(page(8));
  finish({ image: 'pagina-7' });
  await screen.findByText(/Excel no disponible/);
  expect(screen.queryByAltText('Página 3 del informe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect((await screen.findByAltText('Página 3 del informe')).getAttribute('src')).toBe('pagina-8');
  expect(preview).toHaveBeenCalledTimes(3);
  expect(screen.getByRole('status').textContent).toContain('Solo se recibió la página 3');
  expect(screen.queryByRole('button', { name: 'Página 1' })).toBeNull();
  preview.mockResolvedValueOnce({ first_pages: ['inicio', 'detalle'], image: 'pagina-8' });
  fireEvent.click(screen.getByRole('button', { name: 'Volver a cargar' }));
  await screen.findByAltText('Página 1 del informe');
  expect(screen.queryByText(/Solo se recibió/)).toBeNull();
});

it('amplía con la rueda, arrastra en ambos ejes y vuelve a encajar la página seleccionada', () => {
  vi.spyOn(otApi, 'fullscreen').mockImplementation(async (fullscreen) => ({ fullscreen }));
  const { rerender } = render(<DocumentPreview pages={['uno', 'dos', 'tres']} />);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const zoom = () => screen.getByRole('button', { name: 'Ajustar página' }).textContent;
  const inline = screen.getByRole('region', { name: 'Documento A4' });
  expect(fireEvent.wheel(inline, { deltaY: -120 })).toBe(true);
  expect(zoom()).toBe('100%');
  expect(fireEvent.wheel(inline, { deltaY: -120, ctrlKey: true })).toBe(false);
  expect(zoom()).toBe('120%');
  click('Página 2');
  click('Pantalla completa');
  const view = screen.getByRole('region', { name: 'Documento A4' });
  Object.defineProperties(view, {
    scrollHeight: { value: 3000 },
    clientHeight: { value: 600 },
    scrollWidth: { value: 1400 },
    clientWidth: { value: 800 },
    setPointerCapture: { value: vi.fn() },
  });
  expect(view.style.getPropertyValue('--ot-scale')).toBe('1.2');
  expect(fireEvent.wheel(view, { deltaY: 120 })).toBe(false);
  expect(zoom()).toBe('100%');
  expect(view.scrollTop).toBe(1000);
  for (let n = 0; n < 17; n++) fireEvent.wheel(view, { deltaY: -120 });
  expect(zoom()).toBe('400%');
  expect(screen.getByRole('button', { name: 'Ampliar página' }).hasAttribute('disabled')).toBe(true);
  const pointer = (type: string, clientX: number, clientY: number) =>
    fireEvent(
      screen.getByAltText('Página 2 del informe'),
      Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY }), { pointerId: 9 }),
    );
  pointer('pointerdown', 400, 300);
  expect(view.setPointerCapture).toHaveBeenCalledWith(9);
  pointer('pointermove', 220, 100);
  expect([view.scrollLeft, view.scrollTop]).toEqual([480, 1200]);
  pointer('lostpointercapture', 220, 100);
  pointer('pointermove', 200, 60);
  expect([view.scrollLeft, view.scrollTop]).toEqual([480, 1200]);
  fireEvent.wheel(view, { deltaY: 120, shiftKey: true });
  expect(view.scrollTop).toBe(1320);
  fireEvent.scroll(view);
  rerender(<DocumentPreview pages={['otra OT', 'datos', 'fotos']} />);
  expect([view.scrollLeft, view.scrollTop]).toEqual([480, 1320]);
  expect(zoom()).toBe('400%');
  click('Reducir página');
  expect(zoom()).toBe('375%');
  click('Ajustar página');
  expect(zoom()).toBe('100%');
  expect(view.scrollTop).toBe(1000);
  click('Salir de pantalla completa');
  expect(fireEvent.wheel(screen.getByRole('region'), { deltaY: -120 })).toBe(true);
  expect(zoom()).toBe('100%');
});
