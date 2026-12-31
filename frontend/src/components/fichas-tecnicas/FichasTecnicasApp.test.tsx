import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../../hooks/useDialog';
import { ToastProvider } from '../../hooks/useToast';
import Dialog from '../ui/Dialog';
import { fichasTecnicasApi } from './api';
import FichasTecnicasApp from './FichasTecnicasApp';

const { listMock } = vi.hoisted(() => ({
  listMock: vi.fn(async () => ({ reports: [], total: 0 })),
}));

vi.mock('./api', () => ({
  fichasTecnicasApi: {
    list: listMock,
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    clear: vi.fn(),
    previewImport: vi.fn(),
    importFile: vi.fn(),
    renderHtml: vi.fn(),
    renderConsolidatedHtml: vi.fn(),
    htmlToPdf: vi.fn(),
  },
}));

vi.mock('../../utils/pdfAssets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/pdfAssets')>()),
  downloadBase64Pdf: vi.fn(),
  fileToDataUrl: vi.fn(),
}));

function renderApp() {
  return render(
    <ToastProvider>
      <DialogProvider>
        <FichasTecnicasApp />
        <Dialog />
      </DialogProvider>
    </ToastProvider>,
  );
}

describe('FichasTecnicasApp', () => {
  beforeEach(() => {
    listMock.mockResolvedValue({ reports: [], total: 0 });
    localStorage.clear();
  });

  it('keeps the logo picker in the tab order', async () => {
    renderApp();
    const upload = await screen.findByLabelText('Subir logo');
    expect(upload).toHaveAttribute('type', 'file');
    expect(upload.tabIndex).toBe(0);
    upload.focus();
    expect(upload).toHaveFocus();
  });

  it('keeps the catalog when the import preview is cancelled', async () => {
    vi.mocked(fichasTecnicasApi.previewImport).mockResolvedValue({ valid: 1, discarded: 2, existing: 3 });
    const { container } = renderApp();
    const input = container.querySelector('input[type="file"][accept=".csv,.xlsx"]');
    expect(input).not.toBeNull();
    fireEvent.change(input!, { target: { files: [new File(['cliente\nAna'], 'fichas.csv')] } });
    const dialog = await screen.findByRole('region', { name: 'Vista previa de importación' });
    expect(dialog).toHaveTextContent('1 registro válido y 2 filas descartadas');
    expect(dialog).toHaveTextContent('3 registros');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Vista previa de importación' })).toBeNull());
    expect(fichasTecnicasApi.importFile).not.toHaveBeenCalled();
  });

  it('gives the preview the full workspace when Ctrl+. hides the sidebars', async () => {
    renderApp();

    await waitFor(() => expect(listMock).toHaveBeenCalled());

    const workspace = document.querySelector('.tr-workspace') as HTMLElement;
    expect(workspace).toBeTruthy();
    expect(workspace).toHaveAttribute('data-focus-mode', 'off');
    expect(workspace.querySelector('.tr-database')).toBeTruthy();
    expect(workspace.querySelector('.tr-form')).toBeTruthy();
    expect(workspace.querySelector('.tr-preview-wrap')).toBeTruthy();

    fireEvent.keyDown(window, { key: '.', ctrlKey: true });

    expect(workspace).toHaveClass('is-focus');
    expect(workspace).toHaveAttribute('data-focus-mode', 'on');
    expect(workspace).not.toHaveStyle({ gridTemplateColumns: '0px 1fr 0px' });
    expect(workspace.querySelector('.tr-database')).toBeNull();
    expect(workspace.querySelector('.tr-form')).toBeNull();
    expect(workspace.children).toHaveLength(1);
    expect(workspace.querySelector('.tr-preview-wrap')).toBeTruthy();
    expect(screen.getByTestId('ficha-preview-paper')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeInTheDocument();
  });

  it('anchors focus navigation tooltips to the fixed arrow wrappers', async () => {
    listMock.mockResolvedValue({
      reports: [
        {
          id: 'F-001',
          os_numero: 'OS-001',
          cliente: 'Cliente Uno',
          direccion: 'Calle 1',
          distrito: 'Lima',
          fecha: '2026-01-01',
          status: 'draft',
        },
        {
          id: 'F-002',
          os_numero: 'OS-002',
          cliente: 'Cliente Dos',
          direccion: 'Calle 2',
          distrito: 'Lima',
          fecha: '2026-01-02',
          status: 'draft',
        },
      ],
      total: 2,
    });

    renderApp();
    await waitFor(() => expect(listMock).toHaveBeenCalled());

    fireEvent.keyDown(window, { key: '.', ctrlKey: true });

    const previous = screen.getByRole('button', { name: 'Anterior' });
    const next = screen.getByRole('button', { name: 'Siguiente' });
    expect(previous.parentElement).toHaveClass('fixed', 'left-3', 'top-1/2');
    expect(next.parentElement).toHaveClass('fixed', 'right-3', 'top-1/2');
    expect(previous.parentElement).toHaveStyle({ position: 'fixed' });
    expect(next.parentElement).toHaveStyle({ position: 'fixed' });
    expect(previous).not.toHaveClass('fixed');
    expect(next).not.toHaveClass('fixed');
  });
});
