import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  confirm: vi.fn(),
  saveFeatureHistory: vi.fn(),
  api: {
    dialogSave: vi.fn(),
    informesV2List: vi.fn(),
    informesV2Get: vi.fn(),
    informesV2Create: vi.fn(),
    informesV2Update: vi.fn(),
    informesV2Delete: vi.fn(),
    informesV2Clear: vi.fn(),
    reportImportPreview: vi.fn(),
    informesV2ImportFile: vi.fn(),
    informesV2DownloadTemplate: vi.fn(),
    informesV2RenderHtml: vi.fn(),
    informesV2RenderConsolidatedHtml: vi.fn(),
    htmlToPdf: vi.fn(),
  },
}));

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: mocks.addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: mocks.confirm }) }));
vi.mock('../../api', () => ({ api: mocks.api }));
vi.mock('../../utils/history', () => ({ saveFeatureHistory: mocks.saveFeatureHistory }));

import InformesV2App from './InformesV2App';
import { createEmptyInforme } from './types';
import type { InformeV2ListItem } from './types';
import * as exportPdf from './exportPdf';
import * as pdfAssets from '../../utils/pdfAssets';

const report = { ...createEmptyInforme(1), header: { ...createEmptyInforme(1).header, estacion: 'ESTACION 1' } };

const listItem: InformeV2ListItem = {
  id: 'IV2-0001',
  metadata: { informe_id: 1 },
  header: { photo_id: 'F-01', estacion: 'ESTACION 1', suministro: '123', distrito: 'VES' },
  status: 'draft',
};

describe('InformesV2App', () => {
  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.api.informesV2List.mockResolvedValue({ items: [listItem] });
    mocks.api.informesV2Get.mockResolvedValue({ item: report });
    mocks.api.informesV2Update.mockResolvedValue({ success: true, item: report });
    mocks.api.informesV2Delete.mockResolvedValue({ deleted_id: 'R-1' });
    mocks.api.informesV2Clear.mockResolvedValue({});
    mocks.api.reportImportPreview.mockResolvedValue({ valid: 2, discarded: 0, existing: 1 });
    mocks.api.informesV2ImportFile.mockResolvedValue({ imported_count: 2 });
    mocks.api.informesV2DownloadTemplate.mockResolvedValue({
      filename: 'informes_v2_plantilla_nueva.xlsx',
      content_b64: '',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    mocks.api.dialogSave.mockResolvedValue({ paths: ['C:\\salida.pdf'] });
    mocks.api.informesV2RenderHtml.mockResolvedValue({ html: '<html></html>', filename: 'salida.pdf' });
    mocks.api.informesV2RenderConsolidatedHtml.mockResolvedValue({ html: '<html></html>', filename: 'salida.pdf', count: 1 });
    mocks.api.htmlToPdf.mockResolvedValue({ filename: 'salida.pdf', saved_path: 'C:\\salida.pdf' });
    mocks.saveFeatureHistory.mockResolvedValue(undefined);
  });

  it('lists reports on mount and opens one on click', async () => {
    render(<InformesV2App />);

    expect(await screen.findByText('ESTACION 1')).toBeInTheDocument();
    expect(mocks.api.informesV2List).toHaveBeenCalledWith({ summary: true });

    await act(async () => {
      fireEvent.click(screen.getByText('ESTACION 1'));
    });

    expect(mocks.api.informesV2Get).toHaveBeenCalledWith('IV2-0001');
    expect(screen.getByText(/Informe #1/)).toBeInTheDocument();
    expect(screen.getByDisplayValue('ESTACION 1')).toBeInTheDocument();
  });

  it('abre un informe guardado antes de existir la plantilla Reservorios 2', async () => {
    const legacy = JSON.parse(
      JSON.stringify({
        ...report,
        plantilla: undefined,
        reservorios2: undefined,
        header: { ...report.header, contratista: undefined, cod_infraestructura: undefined },
      }),
    ) as typeof report;
    mocks.api.informesV2Get.mockResolvedValue({ item: legacy });
    mocks.api.informesV2Update.mockResolvedValue({ success: true, item: legacy });

    render(<InformesV2App />);
    fireEvent.click(await screen.findByText('ESTACION 1'));
    await act(async () => Promise.resolve());

    expect(screen.getByRole('group', { name: 'Plantilla' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clásica' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Nueva' }));
    expect(screen.getByRole('button', { name: 'Clásica' })).toHaveAttribute('aria-pressed', 'false');
    expect((await screen.findAllByText('CAJA DE REGISTRO')).length).toBeGreaterThan(1);
    expect(document.querySelector('.r2-info')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    });

    expect(mocks.api.informesV2Update).toHaveBeenCalledWith(
      'IV2-0001',
      expect.objectContaining({
        plantilla: 'reservorios2',
        reservorios2: expect.objectContaining({ inspeccion: expect.any(Object) }),
      }),
    );
  });

  it('cambia de plantilla sin informe abierto y las hojas nuevas la usan', async () => {
    mocks.api.informesV2Create.mockResolvedValue({ item: createEmptyInforme(2) });

    render(<InformesV2App />);
    await screen.findByText('ESTACION 1');

    const nueva = screen.getByRole('button', { name: 'Nueva' });
    expect(nueva).not.toBeDisabled();
    fireEvent.click(nueva);

    expect(nueva).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('.r2-info')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Nuevo' }));
    });
    expect(screen.getByRole('button', { name: 'Nueva' })).toHaveAttribute('aria-pressed', 'true');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    });
    expect(mocks.api.informesV2Update).toHaveBeenCalledWith(
      'IV2-0002',
      expect.objectContaining({ plantilla: 'reservorios2' }),
    );
  });

  it('«Nuevo» crea la hoja con la plantilla del informe abierto', async () => {
    mocks.api.informesV2Create.mockResolvedValue({ item: createEmptyInforme(2) });

    render(<InformesV2App />);
    fireEvent.click(await screen.findByText('ESTACION 1'));
    await act(async () => Promise.resolve());

    fireEvent.click(screen.getByRole('button', { name: 'Nueva' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Nuevo' }));
    });

    expect(mocks.api.informesV2Create).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Informe #2/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nueva' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('.r2-info')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    });
    expect(mocks.api.informesV2Update).toHaveBeenCalledWith(
      'IV2-0002',
      expect.objectContaining({ plantilla: 'reservorios2' }),
    );
  });

  it('saves edits through informesV2Update', async () => {
    render(<InformesV2App />);
    fireEvent.click(await screen.findByText('ESTACION 1'));
    await act(async () => Promise.resolve());

    const estacionInput = screen.getByLabelText('Estación');
    fireEvent.change(estacionInput, { target: { value: 'ESTACION 2' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    });

    expect(mocks.api.informesV2Update).toHaveBeenCalledWith(
      'IV2-0001',
      expect.objectContaining({ header: expect.objectContaining({ estacion: 'ESTACION 2' }) }),
    );
    expect(mocks.addToast).toHaveBeenCalledWith({ message: 'Informe guardado', type: 'success' });
  });

  it('deletes the selected report after confirm', async () => {
    render(<InformesV2App />);
    fireEvent.click(await screen.findByText('ESTACION 1'));
    await act(async () => Promise.resolve());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Eliminar informe' }));
    });

    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ type: 'destructive' }));
    expect(mocks.api.informesV2Delete).toHaveBeenCalledWith('IV2-0001');
    expect(mocks.addToast).toHaveBeenCalledWith({ message: 'Informe eliminado', type: 'success' });
  });

  it('imports a file through the hidden input with the selected plantilla', async () => {
    const { container } = render(<InformesV2App />);
    await screen.findByText('ESTACION 1');

    fireEvent.click(screen.getByRole('button', { name: 'Nueva' }));

    const input = container.querySelector('input[type="file"][accept=".csv,.xlsx"]');
    expect(input).not.toBeNull();

    await act(async () => {
      fireEvent.change(input!, { target: { files: [new File(['a,b'], 'informes.xlsx')] } });
    });

    await waitFor(() => expect(mocks.api.informesV2ImportFile).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'informes.xlsx', plantilla: 'reservorios2' }),
    ));
    expect(mocks.api.reportImportPreview).toHaveBeenCalledWith(
      'informes_v2', mocks.api.informesV2ImportFile.mock.calls[0][0],
    );
    expect(mocks.api.reportImportPreview).toHaveBeenCalledBefore(mocks.confirm);
    expect(mocks.confirm).toHaveBeenCalledBefore(mocks.api.informesV2ImportFile);
    expect(mocks.addToast).toHaveBeenCalledWith({ message: '2 informes importados', type: 'success' });
  });

  it('downloads the column template for the selected plantilla', async () => {
    render(<InformesV2App />);
    await screen.findByText('ESTACION 1');

    fireEvent.click(screen.getByRole('button', { name: 'Nueva' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Descargar plantilla' }));
    });

    expect(mocks.api.informesV2DownloadTemplate).toHaveBeenCalledWith('reservorios2');
  });

  it('surfaces a failed list load as an error toast', async () => {
    mocks.api.informesV2List.mockRejectedValue(new Error('backend caído'));
    render(<InformesV2App />);

    await act(async () => Promise.resolve());

    expect(mocks.addToast).toHaveBeenCalledWith({ message: 'backend caído', type: 'error' });
    expect(screen.getByText('No hay informes para mostrar')).toBeInTheDocument();
  });

  it('exports the consolidated report from summaries without loading every full report', async () => {
    render(<InformesV2App />);
    await screen.findByText('ESTACION 1');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Consolidado' }));
    });

    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledWith(
      { message: 'PDF consolidado generado (1): C:\\salida.pdf', type: 'success' },
    ));
    expect(mocks.api.informesV2RenderConsolidatedHtml).toHaveBeenCalled();
    expect(mocks.api.htmlToPdf).toHaveBeenCalledWith(expect.objectContaining({
      html: '<html></html>', filename: 'salida.pdf', outputPath: 'C:\\salida.pdf', return_base64: false,
    }));
    expect(mocks.saveFeatureHistory).toHaveBeenCalledWith(
      'informe_v2', 'salida.pdf', { type: 'consolidado', count: 1 }, 1,
    );
    expect(mocks.api.informesV2Get).not.toHaveBeenCalled();
  });

  it('exports the selected report to PDF and records its history', async () => {
    render(<InformesV2App />);
    fireEvent.click(await screen.findByText('ESTACION 1'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'PDF', exact: true })).toBeEnabled());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'PDF', exact: true }));
    });

    expect(mocks.api.informesV2RenderHtml).toHaveBeenCalledWith(expect.objectContaining({ id: 'IV2-0001' }));
    expect(mocks.api.htmlToPdf).toHaveBeenCalledWith(expect.objectContaining({
      html: '<html></html>', filename: 'salida.pdf', outputPath: 'C:\\salida.pdf', return_base64: false,
    }));
    expect(mocks.saveFeatureHistory).toHaveBeenCalledWith(
      'informe_v2', 'salida.pdf', { type: 'individual', reportId: 'IV2-0001' },
    );
    expect(mocks.addToast).toHaveBeenCalledWith({ message: 'PDF generado: C:\\salida.pdf', type: 'success' });
  });

  it('prepares only each report\'s photo candidates in the consolidated export', async () => {
    const items = [listItem, { ...listItem, id: 'IV2-0002', header: { ...listItem.header, photo_id: ' f-02 ' } }];
    mocks.api.informesV2List.mockResolvedValue({ items });
    const preparePhotos = vi.spyOn(exportPdf, 'preparePhotosForExport');
    vi.spyOn(pdfAssets, 'fileToPdfImageSource').mockImplementation(async (file, key, paths) => {
      const path = `antares-local-image:${key}`;
      paths[path] = `token-${file.name}`;
      return path;
    });
    render(<InformesV2App />);
    fireEvent.click((await screen.findAllByText('ESTACION 1'))[0]);
    await screen.findByLabelText('ID de imágenes');
    const names = ['F-01_7.jpg', 'F-01_3.jpg', 'F-01_1.jpg', 'F-01_2.jpg', 'F-01_4.jpg', 'F-01_5.jpg', 'F-01_6.jpg', 'F-02.jpg', 'other.jpg'];
    const input = screen.getByText('Cargar fotos').closest('label')?.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    fireEvent.change(input!, { target: { files: names.map((name) => new File(['x'], name, { type: 'image/jpeg' })) } });
    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledWith({ message: '9 fotos cargadas', type: 'success' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Consolidado' }));
    });

    expect(preparePhotos).toHaveBeenCalledTimes(2);
    expect(preparePhotos.mock.calls.map(([photos]) => photos.map((photo) => photo.name))).toEqual([
      names.slice(0, 7), ['F-02.jpg'],
    ]);
    expect(mocks.api.informesV2RenderConsolidatedHtml).toHaveBeenCalledWith(expect.objectContaining({
      images_by_id: {
        'IV2-0001': Array.from({ length: 6 }, (_, i) => ({ path: `antares-local-image:iv2-IV2-0001-${i}`, name: `F-01_${i + 1}.jpg` })),
        'IV2-0002': [{ path: 'antares-local-image:iv2-IV2-0002-0', name: 'F-02.jpg' }],
      },
    }));
    expect(mocks.api.htmlToPdf).toHaveBeenCalledWith(expect.objectContaining({
      localImagePaths: expect.objectContaining({ 'antares-local-image:iv2-IV2-0002-0': 'token-F-02.jpg' }),
    }));
  });

  it('does not render or record a PDF when the save dialog is cancelled', async () => {
    mocks.api.dialogSave.mockResolvedValue({ paths: [] });
    render(<InformesV2App />);
    await screen.findByText('ESTACION 1');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Consolidado' }));
    });

    expect(mocks.api.dialogSave).toHaveBeenCalled();
    expect(mocks.api.informesV2RenderConsolidatedHtml).not.toHaveBeenCalled();
    expect(mocks.api.htmlToPdf).not.toHaveBeenCalled();
    expect(mocks.saveFeatureHistory).not.toHaveBeenCalled();
  });

  it('reports PDF conversion failure without recording success', async () => {
    mocks.api.htmlToPdf.mockRejectedValue(new Error('falló conversión'));
    render(<InformesV2App />);
    await screen.findByText('ESTACION 1');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Consolidado' }));
    });

    expect(mocks.addToast).toHaveBeenCalledWith({ message: 'falló conversión', type: 'error' });
    expect(mocks.saveFeatureHistory).not.toHaveBeenCalled();
  });
});
