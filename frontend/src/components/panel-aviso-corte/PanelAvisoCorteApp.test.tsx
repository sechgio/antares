import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const addToast = vi.fn();
const confirm = vi.fn(async () => true);
const sessionState: Record<string, unknown> = {};

const { dialogSave, renderPanelDocument } = vi.hoisted(() => ({
  dialogSave: vi.fn(async () => ({ paths: ['C:/salida/panel.pdf'] })),
  renderPanelDocument: vi.fn(async () => ({ filename: 'panel.pdf', content_base64: '' })),
}));
const previewPanel = { cuadrante: 'Q1', fechaCorte: '2026-12-19', motivo: 'Prueba', imagenes: [], sourceRowIndex: 0 };
const saveFeatureHistory = vi.fn(async () => undefined);

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));
vi.mock('../../api', () => ({ api: { dialogSave, panelAvisoCorteRenderPdf: renderPanelDocument } }));
vi.mock('../../utils/history', () => ({
  saveFeatureHistory: (...a: unknown[]) => saveFeatureHistory(...a),
}));

vi.mock('./components/HeaderForm', () => ({
  default: () => <div data-testid="header-form" />,
}));
vi.mock('./components/LogoPicker', () => ({
  default: () => <div data-testid="logo-picker" />,
}));
vi.mock('./components/ImageUploader', () => ({
  default: ({ onClear }: { onClear: () => void }) => <button data-testid="clear-images" onClick={onClear} />,
}));
vi.mock('./components/ExcelImporter', () => ({
  default: () => <div data-testid="excel-importer" />,
}));
vi.mock('./components/MatchRuleEditor', () => ({
  default: () => <div data-testid="match-rule" />,
}));
vi.mock('./components/AddressColumnSelector', () => ({
  default: () => <div data-testid="address-col" />,
}));
vi.mock('./components/SummaryPanel', () => ({
  default: () => <div data-testid="summary" />,
}));
vi.mock('./components/SheetPreview', () => ({
  default: () => <div data-testid="sheet-preview" />,
}));
vi.mock('./components/ExportBar', () => ({
  default: () => <div data-testid="export-bar" />,
}));
vi.mock('../ui/ThemedSelect', () => ({
  default: ({ 'aria-label': label }: { 'aria-label'?: string }) => <div aria-label={label} />,
}));

vi.mock('./hooks/usePanelSession', () => ({
  usePanelSession: () => sessionState,
}));

import PanelAvisoCorteApp from './PanelAvisoCorteApp';
import { MSG_CUADRANTE_REQUIRED, MSG_NO_PANELS } from './constants';

function makeSession(overrides: Record<string, unknown> = {}) {
  Object.assign(sessionState, {
    images: [],
    logoRight: null,
    excelSource: null,
    headerForm: { cuadrante: '' },
    matchResult: null,
    isExporting: false,
    errors: [],
    previewPanels: [],
    currentPageIndex: 0,
    exportMode: 'include_empty',
    matchRule: { strategy: 'exact', key_column: 'clave' },
    addressColumn: null,
    setHeaderForm: vi.fn(),
    setLogoRight: vi.fn(),
    addImages: vi.fn(),
    removeImage: vi.fn(),
    clearImages: vi.fn(),
    setExcelSource: vi.fn(),
    setMatchRule: vi.fn(),
    setAddressColumn: vi.fn(),
    setIsExporting: vi.fn(),
    clearErrors: vi.fn(),
    setCurrentPageIndex: vi.fn(),
    setExportMode: vi.fn(),
    ...overrides,
  });
  return sessionState;
}

describe('PanelAvisoCorteApp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(sessionState)) delete sessionState[k];
  });

  it('renderiza sidebar, preview y barra de exportación', () => {
    makeSession();
    render(<PanelAvisoCorteApp />);
    expect(screen.getByTestId('header-form')).toBeInTheDocument();
    expect(screen.getByTestId('excel-importer')).toBeInTheDocument();
    expect(screen.getByTestId('sheet-preview')).toBeInTheDocument();
  });

  it('muestra MatchRuleEditor solo cuando hay excelSource', () => {
    makeSession();
    const { rerender } = render(<PanelAvisoCorteApp />);
    expect(screen.queryByTestId('match-rule')).toBeNull();

    makeSession({ excelSource: { columns: ['Clave'] } });
    rerender(<PanelAvisoCorteApp />);
    expect(screen.getByTestId('match-rule')).toBeInTheDocument();
    expect(screen.getByTestId('address-col')).toBeInTheDocument();
  });

  it('exportar sin paneles muestra MSG_NO_PANELS (vía Ctrl+Enter; el botón queda disabled)', async () => {
    makeSession({ previewPanels: [] });
    render(<PanelAvisoCorteApp />);
    expect(screen.getByLabelText('Exportar documento')).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ message: MSG_NO_PANELS, type: 'error' })),
    );
    expect(renderPanelDocument).not.toHaveBeenCalled();
  });

  it('exportar sin cuadrante ni excel muestra MSG_CUADRANTE_REQUIRED', async () => {
    makeSession({
      previewPanels: [previewPanel],
      images: [],
      headerForm: { cuadrante: '  ' },
    });
    render(<PanelAvisoCorteApp />);
    fireEvent.click(screen.getByLabelText('Exportar documento'));
    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: MSG_CUADRANTE_REQUIRED, type: 'error' }),
      ),
    );
    expect(renderPanelDocument).not.toHaveBeenCalled();
  });

  it('exportación exitosa guarda historial y toast de éxito', async () => {
    const setIsExporting = vi.fn();
    makeSession({
      previewPanels: [previewPanel],
      excelSource: { columns: ['Clave'] },
      setIsExporting,
    });
    render(<PanelAvisoCorteApp />);
    fireEvent.click(screen.getByLabelText('Exportar documento'));
    await waitFor(() => expect(renderPanelDocument).toHaveBeenCalledWith(expect.objectContaining({
      output_path: 'C:/salida/panel.pdf',
      format: 'pdf',
    })));
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' })));
    expect(saveFeatureHistory).toHaveBeenCalledWith(
      'panel_aviso_corte',
      'panel.pdf',
      expect.objectContaining({ format: 'pdf', panels: 1 }),
      1,
    );
    expect(setIsExporting).toHaveBeenLastCalledWith(false);
  });

  it('cancelar Guardar no renderiza ni registra éxito y libera la exportación', async () => {
    dialogSave.mockResolvedValueOnce({ paths: [] });
    const setIsExporting = vi.fn();
    makeSession({ previewPanels: [previewPanel], excelSource: { columns: ['Clave'] }, setIsExporting });
    render(<PanelAvisoCorteApp />);
    fireEvent.click(screen.getByLabelText('Exportar documento'));

    await waitFor(() => expect(setIsExporting.mock.calls).toEqual([[true], [false]]));
    expect(dialogSave).toHaveBeenCalledTimes(1);
    expect(renderPanelDocument).not.toHaveBeenCalled();
    expect(saveFeatureHistory).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalled();
  });

  it('un error de escritura no registra éxito y permite volver a exportar', async () => {
    renderPanelDocument.mockRejectedValueOnce(new Error('Disco lleno'));
    const setIsExporting = vi.fn();
    makeSession({ previewPanels: [previewPanel], excelSource: { columns: ['Clave'] }, setIsExporting });
    render(<PanelAvisoCorteApp />);
    const exportButton = screen.getByLabelText('Exportar documento');
    fireEvent.click(exportButton);

    await waitFor(() => expect(setIsExporting.mock.calls).toEqual([[true], [false]]));
    expect(addToast).toHaveBeenCalledWith({ message: 'Disco lleno', type: 'error' });
    expect(saveFeatureHistory).not.toHaveBeenCalled();

    fireEvent.click(exportButton);
    await waitFor(() => expect(setIsExporting.mock.calls).toEqual([[true], [false], [true], [false]]));
    expect(renderPanelDocument).toHaveBeenCalledTimes(2);
    expect(saveFeatureHistory).toHaveBeenCalledTimes(1);
    expect(addToast).toHaveBeenLastCalledWith({ message: 'Exportado: panel.pdf', type: 'success' });
  });

  it('errores de sesión se muestran y Descartar llama clearErrors', () => {
    const clearErrors = vi.fn();
    makeSession({ errors: ['algo falló'], clearErrors });
    render(<PanelAvisoCorteApp />);
    expect(screen.getByText('algo falló')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Descartar'));
    expect(clearErrors).toHaveBeenCalledTimes(1);
  });

  it('limpiar imágenes pasa por confirmación destructiva', async () => {
    const clearImages = vi.fn();
    makeSession({ clearImages });
    render(<PanelAvisoCorteApp />);
    fireEvent.click(screen.getByTestId('clear-images'));
    await waitFor(() => expect(clearImages).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ type: 'destructive' }));
  });
});
