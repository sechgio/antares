import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderView, setupPreviewPanel } from './__tests__/previewPanelView';
import { api } from '../../api';

const CUSTOM_COLS_KEY = 'antares_preview_custom_columns';

function getMappingScrollContainer() {
  const customColumnLabel = screen.getByText('PERSONALIZADA 2');
  const row = customColumnLabel.parentElement;
  const scrollContainer = row?.parentElement;
  if (!scrollContainer) {
    throw new Error('Mapping scroll container not found');
  }
  return scrollContainer;
}

describe('PreviewPanelView column mapping', () => {
  it('muestra el selector antes de construir el documento de vista previa', async () => {
    const { container } = renderView();
    const selector = container.querySelector('input[accept=".csv,.xlsx,.xls"]');
    expect(selector).toBeInTheDocument();
    expect(selector).toBeEnabled();
    expect(screen.getByText('Seleccionar Excel / CSV')).toBeVisible();
    expect(screen.getByLabelText('Elegir plantilla')).toBeEnabled();
    expect(screen.queryByText('Mapeo de Columnas')).toBeNull();
    expect(screen.queryByText('Imágenes')).toBeNull();
    expect(screen.queryByText('Seleccionar y Exportar')).toBeNull();
    expect(screen.queryByTitle('Vista previa de plantilla')).not.toBeInTheDocument();
    expect(await screen.findByTitle('Vista previa de plantilla')).toBeInTheDocument();
    expect(screen.getByText('Mapeo de Columnas')).toBeInTheDocument();
    expect(screen.getByText('Imágenes')).toBeInTheDocument();
    expect(screen.getByText('Seleccionar y Exportar')).toBeInTheDocument();
    expect(container.querySelector('input[accept=".csv,.xlsx,.xls"]')).toBe(selector);
  });

  it('carga la plantilla catalogada solicitada desde Agent', async () => {
    sessionStorage.setItem('agent:open:previewPanel', 'report.html');
    const list = vi
      .spyOn(api, 'templatesList')
      .mockResolvedValue({ templates: [{ id: 'report', name: 'Reporte', filename: 'report.html' }] });
    const get = vi
      .spyOn(api, 'templateGet')
      .mockResolvedValue({ name: 'Reporte', content: '<html><body>Plantilla de prueba</body></html>' });
    try {
      renderView();
      await waitFor(() => expect(get).toHaveBeenCalledWith('report.html'));
      expect(sessionStorage.getItem('agent:open:previewPanel')).toBeNull();
    } finally {
      list.mockRestore();
      get.mockRestore();
    }
  });
  beforeEach(() => {
    setupPreviewPanel();
    localStorage.setItem(
      CUSTOM_COLS_KEY,
      JSON.stringify([
        { id: 'custom_1', name: 'PERSONALIZADA 1', mappedTo: 'NOMBRE' },
        { id: 'custom_2', name: 'PERSONALIZADA 2', mappedTo: 'FECHA' },
      ]),
    );
  });

  afterEach(async () => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  });

  it('keeps the mapping list scroll position after deleting a custom column', async () => {
    renderView();
    await screen.findByText('PERSONALIZADA 2');

    const scrollContainer = getMappingScrollContainer();
    fireEvent.scroll(scrollContainer, { target: { scrollTop: 96 } });
    Object.defineProperty(scrollContainer, 'scrollTop', { value: 96, configurable: true, writable: true });

    fireEvent.click(screen.getAllByRole('button', { name: 'Eliminar' })[0]);

    expect(getMappingScrollContainer().scrollTop).toBe(96);
  });

  it('keeps focus inside the custom column dialog and closes it with Escape', async () => {
    renderView();

    const trigger = await screen.findByRole('button', { name: /Columna Personalizada/i });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: /Agregar Columna Personalizada/ });
    const nameInput = screen.getByPlaceholderText('Ej: FECHA CORTE');
    expect(dialog).toBeInTheDocument();
    expect(document.activeElement).toBe(nameInput);

    fireEvent.keyDown(nameInput, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Agregar Columna Personalizada/ })).not.toBeInTheDocument();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('prepara el PDF de la fila actual sin guardar ni imprimir antes de confirmar', async () => {
    vi.mocked(api.spreadsheetParse).mockResolvedValueOnce({
      workbookName: 'datos.csv',
      sheets: [{ name: 'Datos', rows: [['NIS'], ['REGISTRO-103']] }],
      warnings: [],
    });
    const { container } = renderView();
    fireEvent.change(container.querySelector('input[accept=".csv,.xlsx,.xls"]')!, {
      target: { files: [new File(['NIS\nREGISTRO-103'], 'datos.csv')] },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Cargar registro #1' }));
    const frame = screen.getByTitle('Vista previa de plantilla') as HTMLIFrameElement;
    expect(frame.srcdoc).toContain('REGISTRO-103');
    expect(frame).toHaveAttribute('sandbox', 'allow-same-origin');
    const printers = vi.spyOn(api, 'agentPrintersList').mockResolvedValue({ printers: [{ name: 'Local', default: true }] });
    const pdf = vi.spyOn(api, 'htmlToPdf').mockRejectedValue(new Error('Impresión no disponible'));
    const print = vi.spyOn(api, 'printPdf');
    const save = vi.spyOn(api, 'dialogSave').mockResolvedValue({ paths: ['reporte.pdf'] });
    const button = screen.getByRole('button', { name: 'Imprimir' });
    try {
      fireEvent.click(button);
      expect(await screen.findByText('Impresión no disponible')).toBeVisible();
      expect(pdf).toHaveBeenCalledWith(expect.objectContaining({ html: expect.stringContaining('REGISTRO-103'), return_base64: true }));
      expect(pdf.mock.calls[0][0].outputPath).toBeUndefined();
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
      expect(save).not.toHaveBeenCalled();
      pdf.mockResolvedValueOnce({ filename: 'reporte.pdf', saved_path: 'reporte.pdf' });
      fireEvent.click(screen.getByRole('button', { name: 'Descargar PDF' }));
      await screen.findByText('PDF guardado: reporte.pdf');
      expect(pdf.mock.calls[1][0].outputPath).toBe('reporte.pdf');
      expect(pdf.mock.calls[1][0].return_base64).toBeUndefined();
      expect(print).not.toHaveBeenCalled();
    } finally {
      save.mockRestore();
      print.mockRestore();
      pdf.mockRestore();
      printers.mockRestore();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Todo (1)' }));
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Solo actual' }));
    expect(button).toBeEnabled();
  });

  it('imports CSV via backend spreadsheetParse and adds custom column', async () => {
    const { container } = renderView();
    const fileInput = container.querySelector('input[accept=".csv,.xlsx,.xls"]') as HTMLInputElement | null;

    expect(fileInput).toBeTruthy();
    fireEvent.change(fileInput!, {
      target: {
        files: [new File(['SGIO,OTRA\n1,2'], 'datos.csv', { type: 'text/csv' })],
      },
    });

    await waitFor(() => expect(screen.getByText('1 registros cargados')).toBeInTheDocument());
    fireEvent.click(await screen.findByLabelText('Cerrar vista previa'));

    fireEvent.click(screen.getByRole('button', { name: /Columna Personalizada/i }));

    const nameInput = screen.getByPlaceholderText('Ej: FECHA CORTE');
    fireEvent.change(nameInput, {
      target: { value: 'SGIO EXTRA' },
    });

    const form = nameInput.closest('form');
    expect(form).toBeTruthy();
    fireEvent.click(within(form!).getByRole('button', { name: 'Columna del Excel a Mapear' }));
    fireEvent.click(screen.getByRole('option', { name: 'SGIO' }));
    fireEvent.keyDown(nameInput, { key: 'Enter', code: 'Enter' });

    expect(await screen.findByText('SGIO EXTRA')).toBeInTheDocument();
  }, 15000);

  it.each(['headers-only', 'empty', 'unreadable'])(
    'clears the previous report when a replacement workbook is %s',
    async (replacement) => {
      const parse = vi
        .mocked(api.spreadsheetParse)
        .mockReset()
        .mockResolvedValueOnce({
          workbookName: 'original.csv',
          sheets: [{ name: 'Original', rows: [['SGIO'], ['old-record']] }],
          warnings: [],
        });
      const { container } = renderView();
      const input = container.querySelector('input[accept=".csv,.xlsx,.xls"]')!;
      fireEvent.change(input, { target: { files: [new File(['original'], 'original.csv')] } });
      await screen.findByText('old-record');
      fireEvent.click(screen.getByLabelText('Cerrar vista previa'));
      fireEvent.click(screen.getByRole('button', { name: 'Seleccionar fila' }));
      fireEvent.click(await screen.findByRole('option', { name: /old-record/ }));
      expect(screen.getByRole('button', { name: 'Descargar PDF' })).toBeEnabled();

      if (replacement === 'unreadable') parse.mockRejectedValueOnce(new Error('Archivo ilegible'));
      else
        parse.mockResolvedValueOnce({
          workbookName: 'replacement.csv',
          sheets: replacement === 'empty' ? [] : [{ name: 'Replacement', rows: [['SGIO']] }],
          warnings: [],
        });
      fireEvent.change(input, { target: { files: [new File(['replacement'], 'replacement.csv')] } });
      await waitFor(() => expect(parse).toHaveBeenCalledTimes(2));

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Seleccionar fila' })).toHaveTextContent('-- Seleccionar Fila --'),
      );
      expect(screen.getByRole('button', { name: 'Descargar PDF' })).toBeDisabled();
      expect(screen.queryByText('1 registros cargados')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Todo (0)' }));
      expect(screen.getByRole('button', { name: 'PDF Consolidado' })).toBeDisabled();
    },
  );

  it('disables stale report actions while a spill sheet loads and after it fails, then allows recovery', async () => {
    vi.mocked(api.spreadsheetParse)
      .mockReset()
      .mockResolvedValue({
        workbookName: 'datos.xlsx',
        sheets: [],
        warnings: [],
        result_file_token: 'spill_failure',
        sheet_meta: [
          { name: 'Sheet1', rowCount: 2 },
          { name: 'Sheet2', rowCount: 2 },
        ],
      });
    const page = {
      name: 'Sheet1',
      rows: [['SGIO'], ['old-record']],
      offset: 0,
      limit: 2000,
      total: 2,
      has_more: false,
    };
    let rejectLoad: (error: Error) => void = () => {};
    const pending = new Promise<typeof page>((_resolve, reject) => {
      rejectLoad = reject;
    });
    const getRows = vi
      .mocked(api.spreadsheetGetRows)
      .mockReset()
      .mockResolvedValueOnce(page)
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(page);
    const { container } = renderView();
    fireEvent.change(container.querySelector('input[accept=".csv,.xlsx,.xls"]')!, {
      target: { files: [new File(['workbook'], 'datos.xlsx')] },
    });
    await screen.findByText('old-record');
    fireEvent.click(screen.getByLabelText('Cerrar vista previa'));
    fireEvent.click(screen.getByRole('button', { name: 'Seleccionar fila' }));
    fireEvent.click(await screen.findByRole('option', { name: /old-record/ }));
    expect(screen.getByRole('button', { name: 'Descargar PDF' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Hoja' }));
    fireEvent.click(await screen.findByRole('option', { name: /Sheet2/ }));
    await waitFor(() => expect(getRows).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Descargar PDF' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Seleccionar fila' })).toHaveTextContent('-- Seleccionar Fila --');
    rejectLoad(new Error('No se pudo cargar Sheet2'));
    await screen.findByText('No se pudo cargar Sheet2');
    expect(screen.getByRole('button', { name: 'Descargar PDF' })).toBeDisabled();
    expect(screen.queryByText('1 registros cargados')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Hoja' }));
    fireEvent.click(await screen.findByRole('option', { name: /Sheet1/ }));
    await screen.findByText('old-record');
    expect(screen.getByText('1 registros cargados')).toBeInTheDocument();
  });

  it('does not retain rows from the active spill sheet between selections', async () => {
    vi.mocked(api.spreadsheetParse)
      .mockReset()
      .mockResolvedValue({
        workbookName: 'datos.xlsx',
        sheets: [],
        warnings: [],
        result_file_token: 'spill_preview',
        sheet_meta: [
          { name: 'Sheet1', rowCount: 2 },
          { name: 'Sheet2', rowCount: 3 },
        ],
      });
    const getRows = vi.mocked(api.spreadsheetGetRows);
    getRows.mockReset().mockImplementation(async ({ sheet }) => {
      const rows =
        sheet === 'Sheet2'
          ? [
              ['SGIO', 'OTRA'],
              ['2', 'dos'],
              ['3', 'tres'],
            ]
          : [
              ['SGIO', 'OTRA'],
              ['1', 'uno'],
            ];
      return {
        name: sheet || '',
        rows,
        offset: 0,
        limit: 2000,
        total: rows.length,
        has_more: false,
      };
    });

    const { container } = renderView();
    const fileInput = container.querySelector('input[accept=".csv,.xlsx,.xls"]') as HTMLInputElement | null;
    fireEvent.change(fileInput!, {
      target: {
        files: [
          new File(['workbook'], 'datos.xlsx', {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          }),
        ],
      },
    });

    await waitFor(() => expect(getRows).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Hoja' }));
    fireEvent.click(await screen.findByRole('option', { name: /Sheet1/ }));
    await waitFor(() => expect(getRows).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: 'Hoja' }));
    fireEvent.click(await screen.findByRole('option', { name: /Sheet2/ }));
    await waitFor(() => expect(getRows).toHaveBeenCalledTimes(3));

    fireEvent.click(screen.getByRole('button', { name: 'Hoja' }));
    fireEvent.click(await screen.findByRole('option', { name: /Sheet1/ }));
    await waitFor(() => expect(getRows).toHaveBeenCalledTimes(4));
  }, 15000);

  it('stops paging a large sheet once another sheet is selected', async () => {
    vi.mocked(api.spreadsheetParse)
      .mockReset()
      .mockResolvedValue({
        workbookName: 'grande.xlsx',
        sheets: [],
        warnings: [],
        result_file_token: 'spill_big',
        sheet_meta: [
          { name: 'Sheet1', rowCount: 2 },
          { name: 'Sheet2', rowCount: 50000 },
        ],
      });
    const firstBigPage = {
      name: 'Sheet2',
      rows: [['SGIO'], ['big-1']],
      offset: 0,
      limit: 2000,
      total: 50000,
      has_more: true,
    };
    let resolveBig: (value: typeof firstBigPage) => void = () => {};
    const pendingBig = new Promise<typeof firstBigPage>((resolve) => {
      resolveBig = resolve;
    });
    const getRows = vi.mocked(api.spreadsheetGetRows);
    getRows.mockReset().mockImplementation(async ({ sheet, offset }) => {
      if (sheet === 'Sheet2') return offset ? { ...firstBigPage, offset } : pendingBig;
      return { name: 'Sheet1', rows: [['SGIO'], ['small-1']], offset: 0, limit: 2000, total: 2, has_more: false };
    });

    const { container } = renderView();
    const input = container.querySelector('input[accept=".csv,.xlsx,.xls"]')!;
    fireEvent.change(input, { target: { files: [new File(['wb'], 'grande.xlsx')] } });
    await screen.findByText('small-1');
    fireEvent.click(screen.getByLabelText('Cerrar vista previa'));

    fireEvent.click(screen.getByRole('button', { name: 'Hoja' }));
    fireEvent.click(await screen.findByRole('option', { name: /Sheet2/ }));
    await waitFor(() => expect(getRows).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Hoja' }));
    fireEvent.click(await screen.findByRole('option', { name: /Sheet1/ }));
    await waitFor(() => expect(getRows).toHaveBeenCalledTimes(3));

    await act(async () => {
      resolveBig(firstBigPage);
      await pendingBig;
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(getRows.mock.calls.filter(([body]) => body.sheet === 'Sheet2' && (body.offset ?? 0) > 0)).toHaveLength(0);
  }, 15000);

  it('ignores a pending sheet load after importing a replacement workbook', async () => {
    vi.mocked(api.spreadsheetParse)
      .mockReset()
      .mockResolvedValueOnce({
        workbookName: 'original.xlsx',
        sheets: [],
        warnings: [],
        result_file_token: 'spill_old',
        sheet_meta: [
          { name: 'Sheet1', rowCount: 2 },
          { name: 'Sheet2', rowCount: 2 },
        ],
      })
      .mockResolvedValueOnce({
        workbookName: 'replacement.csv',
        sheets: [{ name: 'New', rows: [['SGIO'], ['new-record']] }],
        warnings: [],
      });
    const page = {
      name: 'Sheet1',
      rows: [['SGIO'], ['old-record']],
      offset: 0,
      limit: 2000,
      total: 2,
      has_more: false,
    };
    let resolveSheet: (value: typeof page) => void = () => {};
    const pending = new Promise<typeof page>((resolve) => {
      resolveSheet = resolve;
    });
    vi.mocked(api.spreadsheetGetRows).mockReset().mockResolvedValueOnce(page).mockReturnValueOnce(pending);
    const { container } = renderView();
    const input = container.querySelector('input[accept=".csv,.xlsx,.xls"]')!;
    fireEvent.change(input, { target: { files: [new File(['original'], 'original.xlsx')] } });
    await screen.findByText('old-record');
    fireEvent.click(screen.getByLabelText('Cerrar vista previa'));
    fireEvent.click(screen.getByRole('button', { name: 'Hoja' }));
    fireEvent.click(await screen.findByRole('option', { name: /Sheet2/ }));
    await waitFor(() => expect(api.spreadsheetGetRows).toHaveBeenCalledTimes(2));

    fireEvent.change(input, { target: { files: [new File(['replacement'], 'replacement.csv')] } });
    await screen.findByText('new-record');
    await act(async () => {
      resolveSheet({ ...page, name: 'Sheet2' });
      await pending;
    });
    expect(screen.getByText('new-record')).toBeInTheDocument();
    expect(screen.queryByText('old-record')).not.toBeInTheDocument();
  });

  it('ignores stale file parses and cleans discarded spill results', async () => {
    type ParseResult = Awaited<ReturnType<typeof api.spreadsheetParse>>;
    let resolveFirst: (result: ParseResult) => void = () => {};
    let resolveSecond: (result: ParseResult) => void = () => {};
    const first = new Promise<ParseResult>((resolve) => {
      resolveFirst = resolve;
    });
    const second = new Promise<ParseResult>((resolve) => {
      resolveSecond = resolve;
    });

    vi.mocked(api.spreadsheetParse)
      .mockReset()
      .mockImplementationOnce(async () => first)
      .mockImplementationOnce(async () => second);
    vi.mocked(api.fileTokenCleanup).mockReset().mockResolvedValue({ cleaned: true });

    const { container } = renderView();
    const fileInput = container.querySelector('input[accept=".csv,.xlsx,.xls"]') as HTMLInputElement | null;
    fireEvent.change(fileInput!, {
      target: { files: [new File(['first'], 'first.csv', { type: 'text/csv' })] },
    });
    await waitFor(() => expect(api.spreadsheetParse).toHaveBeenCalledTimes(1));
    fireEvent.change(fileInput!, {
      target: { files: [new File(['second'], 'second.csv', { type: 'text/csv' })] },
    });

    await waitFor(() => expect(api.spreadsheetParse).toHaveBeenCalledTimes(2));
    resolveSecond({
      workbookName: 'second.csv',
      sheets: [{ name: 'Sheet1', rows: [['ID'], ['second-value']] }],
      warnings: [],
    });
    await waitFor(() => expect(screen.getByText('second-value')).toBeInTheDocument());

    resolveFirst({
      workbookName: 'first.xlsx',
      sheets: [],
      warnings: [],
      result_file_token: 'spill-from-stale-file',
      sheet_meta: [{ name: 'Sheet1', rowCount: 2 }],
    });

    await waitFor(() => expect(api.fileTokenCleanup).toHaveBeenCalledWith('spill-from-stale-file'));
    expect(screen.getByText('second-value')).toBeInTheDocument();
    expect(screen.queryByText('first-value')).not.toBeInTheDocument();
  }, 15000);
});
