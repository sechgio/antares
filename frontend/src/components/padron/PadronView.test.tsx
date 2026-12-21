import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import PadronView, { getRenderableExportSheets, paginateLuriganchoItems } from './PadronView';
import { MAX_PADRON_ITEMS, createInitialItems } from './data';
import { clearImageBase64Cache } from './pdfHelpers';
import { JpegPdf } from '../../utils/jpegPdf';

function renderPadronWithPanel() {
  render(<PadronView />);
  fireEvent.click(screen.getByRole('button', { name: 'Mostrar panel', expanded: false }));
  expect(screen.getByRole('button', { name: 'Ocultar panel', expanded: true })).toBeInTheDocument();
}

describe('PadronView output formats', () => {
  it('switches to the volante lurigancho layout while keeping padron controls', async () => {
    renderPadronWithPanel();

    fireEvent.click(screen.getByLabelText('Formato de salida'));
    fireEvent.click(screen.getByRole('option', { name: /volante lurigancho/i }));
    fireEvent.change(screen.getByDisplayValue('18'), { target: { value: '36' } });

    expect(screen.getByLabelText('Formato de salida')).toHaveTextContent(/volante lurigancho/i);
    expect(screen.getByText('Interrupción')).toBeInTheDocument();
    expect(screen.getByText('Orientación')).toBeInTheDocument();
    expect(screen.getByText('1 de 2')).toBeInTheDocument();
  });

  it('switches to a separate water cut notice configuration', async () => {
    renderPadronWithPanel();

    expect(screen.getByLabelText('Formato de salida')).toHaveTextContent(/Plantilla actual/i);
    expect(screen.getByText('Interrupción')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Formato de salida'));
    fireEvent.click(screen.getByRole('option', { name: /Aviso corte de agua/i }));

    expect(screen.getByLabelText('Formato de salida')).toHaveTextContent(/Aviso corte de agua/i);
    expect(screen.getByText('Aviso de corte')).toBeInTheDocument();
    expect(screen.queryByText('Orientación')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /AVISO DE CORTE DEL SERVICIO DE AGUA POTABLE/i })).toBeInTheDocument();
  });
});

describe('volante lurigancho pagination', () => {
  it('uses a denser follow-up page after the first landscape sheet', () => {
    const pages = paginateLuriganchoItems(createInitialItems(49), 'landscape');

    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveLength(18);
    expect(pages[1]).toHaveLength(31);
  });

  it('uses a denser follow-up page after the first portrait sheet', () => {
    const pages = paginateLuriganchoItems(createInitialItems(87), 'portrait');

    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveLength(37);
    expect(pages[1]).toHaveLength(50);
  });
});

describe('padron folio controls', () => {
  function renderTwoPagePadron() {
    renderPadronWithPanel();
    fireEvent.change(screen.getByDisplayValue('18'), { target: { value: '36' } });
  }

  function sheetFooters(): string[] {
    return Array.from(document.querySelectorAll('.vpad-sheet-foot')).map(
      (el) => el.textContent?.trim() ?? '',
    );
  }

  it('keeps default sequential numbering in preview', () => {
    renderTwoPagePadron();
    expect(sheetFooters()).toEqual(['Página 1 de 2', 'Página 2 de 2']);
  });

  it('applies inverted folio numbering in preview', () => {
    renderTwoPagePadron();

    fireEvent.click(screen.getByRole('button', { name: /Foleado/i }));
    fireEvent.click(screen.getByLabelText(/Invertir orden/i));

    expect(sheetFooters()[0]).toBe('Página 2 de 2');
  });

  it('applies custom start folio in preview', () => {
    renderTwoPagePadron();

    fireEvent.click(screen.getByRole('button', { name: /Foleado/i }));

    const desdeInput = screen.getByLabelText('Desde');
    fireEvent.change(desdeInput, { target: { value: '2' } });

    const hastaInput = screen.getByLabelText('Hasta');
    fireEvent.change(hastaInput, { target: { value: '3' } });

    expect(sheetFooters()).toEqual(['Página 2 de 3', 'Página 3 de 3']);
    expect(screen.getAllByText('Página 2 de 3')).toHaveLength(2);
  });

  it('renders every sequential folio while printing a document longer than the preview window', () => {
    renderPadronWithPanel();
    fireEvent.change(screen.getByLabelText('Total ítems'), { target: { value: '108' } });
    fireEvent.change(screen.getByLabelText('Item final'), { target: { value: '108' } });

    expect(sheetFooters()).toEqual([
      'Página 1 de 6',
      'Página 2 de 6',
      'Página 3 de 6',
      'Página 4 de 6',
      'Página 5 de 6',
    ]);

    let printedFooters: string[] = [];
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {
      printedFooters = sheetFooters();
    });

    fireEvent.click(screen.getByRole('button', { name: /Imprimir/i }));

    expect(printedFooters).toEqual([
      'Página 1 de 6',
      'Página 2 de 6',
      'Página 3 de 6',
      'Página 4 de 6',
      'Página 5 de 6',
      'Página 6 de 6',
    ]);

    expect(sheetFooters()).toHaveLength(5);
    printSpy.mockRestore();
  });

  it('applies page number style in preview', () => {
    renderTwoPagePadron();

    fireEvent.click(screen.getByRole('button', { name: /Foleado/i }));
    fireEvent.click(screen.getByLabelText('Formato de numeración de página'));
    fireEvent.click(screen.getByRole('option', { name: /^N de X/i }));

    expect(sheetFooters()).toEqual(['1 de 2', '2 de 2']);
    expect(sheetFooters().some((t) => t.startsWith('Página'))).toBe(false);

    fireEvent.click(screen.getByLabelText('Formato de numeración de página'));
    fireEvent.click(screen.getByRole('option', { name: /^Solo número/i }));

    expect(sheetFooters()).toEqual(['1', '2']);
  });

  it('applies page number size and font style in preview', () => {
    renderTwoPagePadron();

    fireEvent.click(screen.getByRole('button', { name: /Foleado/i }));
    fireEvent.click(screen.getByLabelText('Tamaño de numeración de página'));
    fireEvent.click(screen.getByRole('option', { name: /Extra grande/i }));
    fireEvent.click(screen.getByLabelText('Estilo tipográfico de numeración de página'));
    fireEvent.click(screen.getByRole('option', { name: /Negrita cursiva/i }));

    const footer = document.querySelector('.vpad-sheet-foot') as HTMLElement | null;
    expect(footer).toBeTruthy();
    expect(footer?.style.fontSize).toBe('18px');
    expect(footer?.style.fontWeight).toBe('700');
    expect(footer?.style.fontStyle).toBe('italic');
  });
});

describe('padron count safeguards', () => {
  it('caps manual total rows before rendering the preview', () => {
    renderPadronWithPanel();

    const input = screen.getByLabelText('Total ítems') as HTMLInputElement;
    fireEvent.change(input, { target: { value: String(MAX_PADRON_ITEMS + 1) } });

    expect(input.value).toBe(String(MAX_PADRON_ITEMS));
  });
});

describe('padron PDF export guards', () => {
  it('adds every exported sheet across batches to the PDF', async () => {
    const addPage = vi.spyOn(JpegPdf.prototype, 'addPage').mockImplementation(() => {});
    const save = vi.spyOn(JpegPdf.prototype, 'save').mockImplementation(() => {});
    vi.doMock('html-to-image', () => ({
      getFontEmbedCSS: async () => '',
      toCanvas: async () => ({
        toBlob(callback: (blob: { arrayBuffer: () => Promise<ArrayBuffer> }) => void) {
          callback({ arrayBuffer: async () => new ArrayBuffer(1) });
        },
      }),
    }));
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1123);
    const historySave = vi.spyOn(api, 'historySave').mockResolvedValue({ id: 1 });
    const images = vi.spyOn(globalThis, 'Image').mockImplementation(function () {
      const image = document.createElement('img');
      queueMicrotask(() => image.dispatchEvent(new Event('error')));
      return image;
    });
    clearImageBase64Cache();

    try {
      renderPadronWithPanel();
      fireEvent.change(screen.getByLabelText('Total ítems'), { target: { value: '198' } });
      fireEvent.change(screen.getByLabelText('Item final'), { target: { value: '198' } });
      const download = screen.getByRole('button', { name: 'Descargar PDF' });
      await waitFor(() => expect(download).toBeEnabled());
      fireEvent.click(download);
      expect(download).toBeDisabled();
      await waitFor(() => expect(download).toBeEnabled(), { container: download, timeout: 3000 });

      expect(document.querySelector('.vpad-pdf-export-root')).not.toBeInTheDocument();
      expect(save).toHaveBeenCalledWith('padron-1-198.pdf');
      expect(historySave).toHaveBeenCalledWith(expect.objectContaining({ run_type: 'padron', ok_count: 198 }));
      expect(addPage.mock.calls.map(([jpeg, ...size]) => [jpeg.length, ...size])).toEqual(
        Array.from({ length: 11 }, () => [1, 297, 210]),
      );
    } finally {
      addPage.mockRestore();
      save.mockRestore();
      vi.doUnmock('html-to-image');
      width.mockRestore();
      historySave.mockRestore();
      images.mockRestore();
      clearImageBase64Cache();
    }
  });

  it('only returns export sheets that have a measurable width', () => {
    const wrapper = document.createElement('div');
    const hiddenSheet = document.createElement('div');
    hiddenSheet.className = 'vpad-sheet';
    const visibleSheet = document.createElement('div');
    visibleSheet.className = 'vpad-sheet';

    Object.defineProperty(hiddenSheet, 'offsetWidth', { value: 0 });
    Object.defineProperty(visibleSheet, 'offsetWidth', { value: 1123 });

    wrapper.append(hiddenSheet, visibleSheet);

    expect(getRenderableExportSheets(wrapper)).toEqual([visibleSheet]);
  });
});
