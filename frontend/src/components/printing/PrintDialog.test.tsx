import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import type { PrintMode, PrintPaper } from '../../api/toolsApi';
import { stageFileForIpc } from '../../utils/stageFile';
import { parsePrintPages } from './printDocument';
import PrintDialog from './PrintDialog';

vi.mock('../../api', () => ({
  api: { agentPrintersList: vi.fn(), printPdf: vi.fn(), fileTokenCleanup: vi.fn() },
}));
vi.mock('../../utils/stageFile', () => ({ stageFileForIpc: vi.fn() }));

const destroy = vi.fn(async () => {});
vi.mock('../../lib/pdfjs', () => ({
  ensurePdfJs: async () => ({
    getDocument: () => ({
      destroy,
      promise: Promise.resolve({
        numPages: 5,
        getPage: async () => ({
          getViewport: () => ({ width: 600, height: 800 }),
          render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
        }),
      }),
    }),
  }),
}));

const send = () => screen.getByRole('button', { name: 'Imprimir' });
const paper = () => screen.getByLabelText('Tamaño de papel');
const quality = () => screen.getByLabelText('Calidad de impresión');
const qualities = [
  { value: 'quality-Standard', label: 'Estándar', default: true },
  { value: 'quality-HighQuality', label: 'Alta', default: false },
];
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

function fullModes(...papers: PrintPaper[]): PrintMode[] {
  return papers.flatMap((paper_size) =>
    (['color', 'monochrome'] as const).flatMap((color) =>
      (['none', 'long_edge', 'short_edge'] as const).map((duplex) => ({ paper_size, color, duplex })),
    ),
  );
}

async function open(token: string | undefined = 'antares-read_test') {
  const prepare = vi.fn(async () => ({ filename: 'test.pdf', pdf_base64: 'YWJj', file_token: token }));
  const onClose = vi.fn();
  const view = render(<PrintDialog job={{ prepare }} onClose={onClose} />);
  await screen.findByText('Página 1 de 5');
  return { ...view, onClose, prepare };
}

describe('Impresión de PDF', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
    vi.mocked(api.agentPrintersList).mockResolvedValue({
      qualities,
      print_modes: fullModes('A4', 'A5', 'Letter'),
      printers: [
        { name: 'Oficina', default: false },
        { name: 'Recepción', default: true },
      ],
    });
    vi.mocked(api.fileTokenCleanup).mockResolvedValue({ cleaned: true });
    vi.mocked(api.printPdf).mockResolvedValue({ queued: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it.each(['', '1,', '0', '2-1', '1-6', '2.5', '1, 2x', '1-999999999'])('rechaza el rango %j completo', (range) => {
    expect(parsePrintPages(range, 5)).toEqual([]);
  });

  it('revisa el PDF sin enviar y confirma una sola vez con la impresora, el rango y las copias elegidas', async () => {
    const { prepare, unmount } = await open();
    expect(screen.getByLabelText('Impresora')).toHaveTextContent('Recepción');
    click('Impresora');
    fireEvent.click(screen.getByRole('option', { name: 'Oficina' }));
    click('Página siguiente');
    await screen.findByText('Página 2 de 5');
    click('Rango');
    change('Rango de páginas', '3-6');
    expect(send()).toBeDisabled();
    change('Rango de páginas', '5, 2-3, 3');
    change('Copias', '100');
    expect(send()).toBeDisabled();
    change('Copias', '2');
    expect(screen.getByText('3 páginas × 2 copias')).toBeVisible();
    expect(screen.getByText('6 hojas')).toBeVisible();
    click('Blanco y negro');
    expect(screen.getByLabelText('Página 2')).toHaveClass('grayscale');
    click('Doble cara');
    expect(screen.getByText('4 hojas')).toBeVisible();
    expect(screen.getByLabelText('Voltear por')).toHaveTextContent('Borde largo');
    click('Voltear por');
    fireEvent.click(screen.getByRole('option', { name: 'Borde corto' }));
    await waitFor(() => expect(paper()).toBeEnabled());
    click('Tamaño de papel');
    fireEvent.click(screen.getByRole('option', { name: 'Carta' }));
    click('Horizontal');
    expect(await screen.findByText('Carta · 279.4 × 215.9 mm')).toBeVisible();
    click('Márgenes');
    fireEvent.click(screen.getByRole('option', { name: 'Personalizados' }));
    change('Superior', '12.5');
    change('Derecho', '8');
    change('Inferior', '15');
    await waitFor(() => expect(quality()).toHaveTextContent('Estándar'));
    expect(api.agentPrintersList).toHaveBeenCalledWith({
      printer_name: 'Oficina',
      orientation: 'landscape',
      quality_for: { paper_size: 'Letter', color: 'monochrome', duplex: 'short_edge' },
    });
    click('Calidad de impresión');
    fireEvent.click(screen.getByRole('option', { name: 'Alta' }));
    expect(api.printPdf).not.toHaveBeenCalled();
    const button = send();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText(/Enviado a la cola de Oficina/)).toBeVisible();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(api.printPdf).toHaveBeenCalledTimes(1);
    expect(api.printPdf).toHaveBeenCalledWith({
      pdf_path: 'antares-read_test',
      printer_name: 'Oficina',
      pages: [2, 3, 5],
      copies: 2,
      color: 'monochrome',
      duplex: 'short_edge',
      paper_size: 'Letter',
      driver_quality: 'quality-HighQuality',
      orientation: 'landscape',
      margins_mm: { top: 12.5, right: 8, bottom: 15, left: 10 },
    });
    unmount();
    expect(api.fileTokenCleanup).toHaveBeenCalledWith('antares-read_test');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('impide imprimir sin área disponible y vuelve a validar al girar el papel o cambiar los márgenes', async () => {
    await open();
    click('Tamaño de papel');
    fireEvent.click(screen.getByRole('option', { name: 'A5' }));
    click('Márgenes');
    fireEvent.click(screen.getByRole('option', { name: 'Personalizados' }));
    change('Izquierdo', '');
    expect(send()).toBeDisabled();
    change('Izquierdo', '80');
    change('Derecho', '68');
    expect(screen.getByRole('alert')).toHaveTextContent('deja espacio');
    expect(send()).toBeDisabled();
    click('Horizontal');
    await waitFor(() => expect(send()).toBeEnabled());
    click('Vertical');
    await waitFor(() => expect(paper()).toBeEnabled());
    expect(send()).toBeDisabled();
    click('Márgenes');
    fireEvent.click(screen.getByRole('option', { name: 'Estrechos · 5 mm' }));
    expect(screen.queryByLabelText('Izquierdo')).not.toBeInTheDocument();
    await waitFor(() => expect(send()).toBeEnabled());
    click('Tamaño de papel');
    fireEvent.click(screen.getByRole('option', { name: 'A4' }));
    expect(screen.getByText('A4 · 210 × 297 mm')).toBeVisible();
    await waitFor(() => expect(send()).toBeEnabled());
    expect(api.printPdf).not.toHaveBeenCalled();
  });

  it('filtra al cambiar de impresora, conserva tamaños válidos y sustituye los incompatibles', async () => {
    await open();
    await waitFor(() => expect(paper()).toHaveTextContent('A4'));
    click('Tamaño de papel');
    expect(screen.queryByRole('option', { name: 'A3' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'A5' }));
    vi.mocked(api.agentPrintersList).mockImplementation(async (query) => ({
      qualities,
      printers: [],
      print_modes:
        query?.printer_name !== 'Oficina'
          ? fullModes('Letter', 'A4', 'A5')
          : [{ paper_size: 'Letter', color: 'monochrome', duplex: 'none' }],
    }));
    click('Impresora');
    fireEvent.click(screen.getByRole('option', { name: 'Oficina' }));
    expect(api.agentPrintersList).toHaveBeenCalledWith({
      printer_name: 'Oficina',
      include_modes: true,
      orientation: 'portrait',
    });
    await waitFor(() => expect(paper()).toHaveTextContent('Carta'));
    expect(screen.queryByText('Doble cara')).not.toBeInTheDocument();
    expect(screen.queryByText('Color')).not.toBeInTheDocument();
    expect(screen.getByText('Blanco y negro')).toBeVisible();
    expect(screen.getByLabelText('Página 1')).toHaveClass('grayscale');
    click('Tamaño de papel');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.click(screen.getByRole('option', { name: 'Carta' }));
    click('Impresora');
    fireEvent.click(screen.getByRole('option', { name: 'Recepción' }));
    await waitFor(() => expect(paper()).toHaveTextContent('Carta'));
    expect(screen.getByRole('button', { name: 'Color' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Página 1')).not.toHaveClass('grayscale');
    click('Doble cara');
    await waitFor(() => expect(paper()).toBeEnabled());
    click('Horizontal');
    await waitFor(() => expect(paper()).toBeEnabled());
    expect(api.agentPrintersList).toHaveBeenCalledWith({
      printer_name: 'Recepción',
      include_modes: true,
      orientation: 'landscape',
    });
    expect(paper()).toHaveTextContent('Carta');
    expect(api.printPdf).not.toHaveBeenCalled();
  });

  it('limita las caras por papel y envía una cara al cambiar a una impresora sin dúplex', async () => {
    const printers = [
      { name: 'Oficina', default: false },
      { name: 'Recepción', default: true },
    ];
    vi.mocked(api.agentPrintersList).mockImplementation(async (query) => ({
      qualities,
      printers,
      print_modes:
        query?.printer_name === 'Recepción'
          ? fullModes('A4', 'Legal').filter(
              (m) => m.duplex === 'none' || (m.paper_size === 'A4' && m.duplex === 'short_edge'),
            )
          : [{ paper_size: 'A4', color: 'monochrome', duplex: 'none' }],
    }));
    await open();
    await waitFor(() => expect(send()).toBeEnabled());
    click('Tamaño de papel');
    fireEvent.click(screen.getByRole('option', { name: 'Legal' }));
    expect(screen.queryByText('Doble cara')).not.toBeInTheDocument();
    click('Tamaño de papel');
    fireEvent.click(screen.getByRole('option', { name: 'A4' }));
    click('Doble cara');
    expect(screen.getByText('Borde corto')).toBeVisible();
    expect(screen.getByText('3 hojas')).toBeVisible();
    click('Impresora');
    fireEvent.click(screen.getByRole('option', { name: 'Oficina' }));
    await waitFor(() => expect(send()).toBeEnabled());
    expect(screen.getByText('5 hojas')).toBeVisible();
    expect(screen.queryByText('Doble cara')).not.toBeInTheDocument();
    expect(screen.queryByText('Voltear por')).not.toBeInTheDocument();
    fireEvent.click(send());
    expect(await screen.findByText(/Enviado a la cola de Oficina/)).toBeVisible();
    expect(api.printPdf).toHaveBeenCalledWith(
      expect.objectContaining({ printer_name: 'Oficina', color: 'monochrome', duplex: 'none' }),
    );
  });

  it('filtra por color, papel y borde con una sola consulta de modos por orientación', async () => {
    vi.mocked(api.agentPrintersList).mockImplementation(async () => ({
      qualities,
      printers: [{ name: 'Oficina', default: true }],
      print_modes: [
        { paper_size: 'A4', color: 'color', duplex: 'none' },
        { paper_size: 'A4', color: 'monochrome', duplex: 'none' },
        { paper_size: 'A4', color: 'monochrome', duplex: 'long_edge' },
        { paper_size: 'Legal', color: 'monochrome', duplex: 'none' },
      ],
    }));
    await open();
    await waitFor(() => expect(send()).toBeEnabled());
    expect(screen.queryByText('Doble cara')).not.toBeInTheDocument();
    click('Blanco y negro');
    click('Doble cara');
    expect(screen.queryByText('Color')).not.toBeInTheDocument();
    expect(screen.getByText('Borde largo')).toBeVisible();
    expect(screen.queryByText('Borde corto')).not.toBeInTheDocument();
    click('Tamaño de papel');
    expect(screen.queryByRole('option', { name: 'Legal' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'A4' }));
    click('Una cara');
    click('Color');
    click('Tamaño de papel');
    fireEvent.click(screen.getByRole('option', { name: 'Legal' }));
    expect(screen.getByLabelText('Página 1')).toHaveClass('grayscale');
    expect(screen.queryByText('Color')).not.toBeInTheDocument();
    expect(vi.mocked(api.agentPrintersList).mock.calls.filter(([query]) => !query?.quality_for)).toHaveLength(2);
    await waitFor(() => expect(send()).toBeEnabled());
    expect(api.printPdf).not.toHaveBeenCalled();
  });

  it('bloquea el envío durante la consulta e ignora respuestas atrasadas de otra impresora', async () => {
    await open();
    await waitFor(() => expect(send()).toBeEnabled());
    let finish!: () => void;
    vi.mocked(api.agentPrintersList).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ printers: [], print_modes: [{ paper_size: 'Legal', color: 'monochrome', duplex: 'none' }] });
        }),
    );
    click('Impresora');
    fireEvent.click(screen.getByRole('option', { name: 'Oficina' }));
    expect(send()).toBeDisabled();
    expect(paper()).toBeDisabled();
    expect(paper()).toHaveTextContent('Consultando');
    click('Impresora');
    fireEvent.click(screen.getByRole('option', { name: 'Recepción' }));
    await waitFor(() => expect(send()).toBeEnabled());
    await act(async () => finish());
    expect(paper()).toHaveTextContent('A4');
    expect(screen.getByRole('button', { name: 'Color' })).toHaveAttribute('aria-pressed', 'true');
    click('Tamaño de papel');
    expect(screen.queryByRole('option', { name: 'Legal' })).not.toBeInTheDocument();
  });

  it('no ofrece tamaños inventados si Windows falla o no admite la combinación', async () => {
    await open();
    await waitFor(() => expect(send()).toBeEnabled());
    vi.mocked(api.agentPrintersList).mockRejectedValueOnce(new Error('No se pudo consultar el puerto'));
    click('Horizontal');
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo consultar el puerto');
    expect(paper()).toBeDisabled();
    expect(send()).toBeDisabled();
    vi.mocked(api.agentPrintersList).mockImplementation(async (query) => ({
      printers: [],
      qualities,
      print_modes: query?.orientation === 'portrait' ? fullModes('A4') : [],
    }));
    click('Reintentar');
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin tamaños compatibles');
    expect(send()).toBeDisabled();
    click('Vertical');
    await waitFor(() => expect(send()).toBeEnabled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('permite volver a todas las páginas y cancelar sin enviar', async () => {
    const { onClose } = await open();
    click('Ampliar página');
    click('Ajustar página');
    click('Actual');
    click('Página siguiente');
    await waitFor(() => expect(send()).toBeEnabled());
    click('Página anterior');
    await waitFor(() => expect(send()).toBeEnabled());
    click('Todas');
    expect(screen.getByText('5 páginas × 1 copia')).toBeVisible();
    click('Blanco y negro');
    click('Color');
    expect(screen.getByLabelText('Página 1')).not.toHaveClass('grayscale');
    click('Doble cara');
    click('Añadir copia');
    expect(screen.getByText('6 hojas')).toBeVisible();
    click('Quitar copia');
    click('Una cara');
    expect(screen.queryByLabelText('Voltear por')).not.toBeInTheDocument();
    expect(screen.getByText('5 hojas')).toBeVisible();
    await waitFor(() => expect(send()).toBeEnabled());
    click('Cancelar');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.printPdf).not.toHaveBeenCalled();
  });

  it('usa solo la página visible del PDF sin token y muestra el rechazo de la cola', async () => {
    vi.mocked(stageFileForIpc).mockResolvedValue('antares-read_staged');
    vi.mocked(api.printPdf).mockResolvedValueOnce({ queued: false, reason: 'Impresora desconectada' });
    await open('');
    click('Actual');
    click('Página siguiente');
    await waitFor(() => expect(send()).toBeEnabled());
    fireEvent.click(send());
    expect(await screen.findByRole('alert')).toHaveTextContent('Impresora desconectada');
    expect(api.printPdf).toHaveBeenCalledWith({
      pdf_path: 'antares-read_staged',
      printer_name: 'Recepción',
      pages: [2],
      driver_quality: 'quality-Standard',
      copies: 1,
      color: 'color',
      duplex: 'none',
      paper_size: 'A4',
      orientation: 'portrait',
      margins_mm: { top: 0, right: 0, bottom: 0, left: 0 },
    });
  });

  it('conserva la calidad compatible, usa la única resolución de otra impresora y restaura la elección', async () => {
    await open();
    await waitFor(() => expect(quality()).toBeEnabled());
    click('Calidad de impresión');
    fireEvent.click(screen.getByRole('option', { name: 'Alta' }));
    click('Doble cara');
    await waitFor(() => expect(quality()).toHaveTextContent('Alta'));
    vi.mocked(api.agentPrintersList).mockImplementation(async (query) => ({
      printers: [],
      print_modes: fullModes('A4'),
      qualities:
        query?.printer_name === 'Oficina' ? [{ value: 'dpi-300x300', label: '300 ppp', default: true }] : qualities,
    }));
    click('Impresora');
    fireEvent.click(screen.getByRole('option', { name: 'Oficina' }));
    expect(await screen.findByText('300 ppp')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Calidad de impresión' })).not.toBeInTheDocument();
    click('Impresora');
    fireEvent.click(screen.getByRole('option', { name: 'Recepción' }));
    await waitFor(() => expect(quality()).toHaveTextContent('Alta'));
    expect(api.printPdf).not.toHaveBeenCalled();
  });

  it('descarta respuestas de calidad antiguas, bloquea al fallar y permite reintentar', async () => {
    await open();
    await waitFor(() => expect(send()).toBeEnabled());
    let finish!: () => void;
    vi.mocked(api.agentPrintersList).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ printers: [], qualities: [{ value: 'old', label: 'Antigua', default: true }] });
        }),
    );
    click('Blanco y negro');
    expect(send()).toBeDisabled();
    expect(quality()).toBeDisabled();
    vi.mocked(api.agentPrintersList).mockRejectedValueOnce(new Error('Error de calidad'));
    click('Doble cara');
    expect(await screen.findByRole('alert')).toHaveTextContent('Error de calidad');
    expect(send()).toBeDisabled();
    click('Reintentar');
    await waitFor(() => expect(send()).toBeEnabled());
    await act(async () => finish());
    expect(quality()).toHaveTextContent('Estándar');
    expect(api.printPdf).not.toHaveBeenCalled();
  });

  it('usa el ajuste de Windows sin inventar calidades si no hay opciones configurables', async () => {
    await open();
    await waitFor(() => expect(send()).toBeEnabled());
    vi.mocked(api.agentPrintersList).mockResolvedValueOnce({ printers: [], qualities: [] });
    click('Blanco y negro');
    expect(await screen.findByText('Predeterminada')).toBeVisible();
    fireEvent.click(send());
    expect(await screen.findByText(/Enviado a la cola/)).toBeVisible();
    expect(vi.mocked(api.printPdf).mock.calls[0][0]).not.toHaveProperty('driver_quality');
  });

  it('muestra el documento sin permitir el envío cuando no hay impresoras', async () => {
    vi.mocked(api.agentPrintersList).mockResolvedValueOnce({ printers: [] });
    await open();
    expect(screen.getByRole('alert')).toHaveTextContent('No hay impresoras');
    expect(send()).toBeDisabled();
  });
});
