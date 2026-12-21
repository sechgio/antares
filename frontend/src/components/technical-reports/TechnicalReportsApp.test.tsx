import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  confirm: vi.fn(),
  api: {
    technicalReportsList: vi.fn(),
    technicalReportsGet: vi.fn(),
    technicalReportsCreate: vi.fn(),
    technicalReportsUpdate: vi.fn(),
    technicalReportsDelete: vi.fn(),
    technicalReportsClear: vi.fn(),
    reportImportPreview: vi.fn(),
    technicalReportsImportFile: vi.fn(),
    technicalReportsRenderHtml: vi.fn(),
    technicalReportsRenderConsolidatedHtml: vi.fn(),
    htmlToPdf: vi.fn(),
  },
}));

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: mocks.addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: mocks.confirm }) }));
vi.mock('../../api', () => ({ api: mocks.api }));

import TechnicalReportsApp from './TechnicalReportsApp';
import type { TechnicalReportListItem } from './types';
import { createReport } from './reportFixture';

const report = createReport();
const listItem: TechnicalReportListItem = {
  id: 'RPT-0001',
  metadata: { informe_id: 1 },
  header: { cs: 'SUR', codigo_infraestructura: 'RES-01' },
  status: 'draft',
};

async function openReport() {
  render(<TechnicalReportsApp />);
  const row = await screen.findByText('SUR', { selector: '.tr-list-main' });
  await act(async () => {
    fireEvent.click(row);
  });
}

describe('TechnicalReportsApp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.api.technicalReportsList.mockResolvedValue({ items: [listItem] });
    mocks.api.technicalReportsGet.mockResolvedValue({ item: report });
    mocks.api.technicalReportsUpdate.mockResolvedValue({ success: true, item: report });
    mocks.api.technicalReportsDelete.mockResolvedValue({ deleted_id: 'RPT-0001' });
    mocks.api.technicalReportsClear.mockResolvedValue({});
    mocks.api.reportImportPreview.mockResolvedValue({ valid: 2, discarded: 1, existing: 1 });
    mocks.api.technicalReportsImportFile.mockResolvedValue({ imported_count: 2 });
  });

  it('lists reports on mount and opens one on click', async () => {
    await openReport();

    expect(mocks.api.technicalReportsList).toHaveBeenCalledWith({ summary: true });
    expect(mocks.api.technicalReportsGet).toHaveBeenCalledWith('RPT-0001');
    expect(screen.getByText(/Informe #1/)).toBeInTheDocument();
    expect(screen.getByDisplayValue('ACCIONA')).toBeInTheDocument();
  });

  it('lets narrow layouts switch among the named list, preview and editor tabs', async () => {
    const { container } = render(<TechnicalReportsApp />);
    await screen.findByText('SUR', { selector: '.tr-list-main' });
    const pane = container.querySelector('.tr-workspace');
    for (const [name, view] of [['Informes', 'db'], ['Vista previa', 'preview'], ['Editar', 'form']]) {
      const tab = screen.getByRole('tab', { name });
      fireEvent.click(tab);
      expect(tab).toHaveAttribute('aria-selected', 'true');
      expect(pane).toHaveAttribute('data-mobile-tab', view);
    }
  });

  it('saves edits through technicalReportsUpdate', async () => {
    await openReport();

    const csInput = screen.getByDisplayValue('SUR');
    fireEvent.change(csInput, { target: { value: 'NORTE' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    });

    expect(mocks.api.technicalReportsUpdate).toHaveBeenCalledWith(
      'RPT-0001',
      expect.objectContaining({ header: expect.objectContaining({ cs: 'NORTE' }) }),
    );
    expect(mocks.addToast).toHaveBeenCalledWith({ message: 'Informe guardado', type: 'success' });
  });

  it('deletes the selected report after confirm', async () => {
    await openReport();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Eliminar informe' }));
    });

    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ type: 'destructive' }));
    expect(mocks.api.technicalReportsDelete).toHaveBeenCalledWith('RPT-0001');
    expect(mocks.addToast).toHaveBeenCalledWith({ message: 'Informe eliminado', type: 'success' });
  });

  it('imports a file through the hidden input', async () => {
    const { container } = render(<TechnicalReportsApp />);
    await screen.findByText('SUR', { selector: '.tr-list-main' });

    const input = container.querySelector('input[type="file"]');
    expect(input).not.toBeNull();

    await act(async () => {
      fireEvent.change(input!, { target: { files: [new File(['a,b'], 'informes.csv', { type: 'text/csv' })] } });
    });

    await waitFor(() => expect(mocks.api.technicalReportsImportFile).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'informes.csv' }),
    ));
    expect(mocks.api.reportImportPreview).toHaveBeenCalledWith(
      'technical_reports', mocks.api.technicalReportsImportFile.mock.calls[0][0],
    );
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('2 registros válidos y 1 fila descartada'),
      type: 'destructive',
    }));
    expect(mocks.api.reportImportPreview).toHaveBeenCalledBefore(mocks.confirm);
    expect(mocks.confirm).toHaveBeenCalledBefore(mocks.api.technicalReportsImportFile);
    expect(mocks.addToast).toHaveBeenCalledWith({ message: '2 informes importados', type: 'success' });
  });

  it('surfaces a failed list load as an error toast', async () => {
    mocks.api.technicalReportsList.mockRejectedValue(new Error('backend caído'));
    render(<TechnicalReportsApp />);

    await act(async () => Promise.resolve());

    expect(mocks.addToast).toHaveBeenCalledWith({ message: 'backend caído', type: 'error' });
    expect(screen.getByText('No hay informes para mostrar')).toBeInTheDocument();
  });
});
