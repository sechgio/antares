import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderView, setupPreviewPanel } from './__tests__/previewPanelView';
import { api } from '../../api';

const REPORT_RECIPE_KEY = 'antares:report-generator:recipe:v1';

describe('configuraciones del Generador de Reportes', () => {
  beforeEach(setupPreviewPanel);

  it('mantiene la carga y el selector de plantilla sin mostrar ni aplicar la configuración guardada', async () => {
    localStorage.setItem(
      REPORT_RECIPE_KEY,
      JSON.stringify({
        version: 1,
        template: null,
        idColumn: 'NIS',
        mappings: { nis: 'NIS', direccion: 'Dirección' },
        requiresImages: false,
        exportScope: 'all',
        pdfQuality: 'high',
      }),
    );
    vi.mocked(api.spreadsheetParse).mockResolvedValueOnce({
      workbookName: 'datos.csv',
      sheets: [
        {
          name: 'Datos',
          rows: [
            ['NIS', 'Domicilio'],
            ['100', 'Av. Demo'],
          ],
        },
      ],
      warnings: [],
    });
    const saved = localStorage.getItem(REPORT_RECIPE_KEY);
    const { container } = renderView();
    expect(screen.getByLabelText('Subir plantilla HTML')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Elegir plantilla' })).toBeEnabled();
    expect(screen.queryByText('Recordar configuración')).not.toBeInTheDocument();
    expect(screen.queryByText('Usar configuración anterior')).not.toBeInTheDocument();
    fireEvent.change(container.querySelector('input[accept=".csv,.xlsx,.xls"]')!, {
      target: { files: [new File(['datos'], 'datos.csv')] },
    });
    fireEvent.click(await screen.findByLabelText('Cerrar vista previa'));
    expect(screen.queryByText(/Columnas cambiadas o ausentes/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Descargar PDF' })).toBeDisabled();
    expect(localStorage.getItem(REPORT_RECIPE_KEY)).toBe(saved);
  });

  it('reports the sheet and both physical columns instead of overwriting duplicate headers', async () => {
    vi.mocked(api.spreadsheetParse).mockResolvedValueOnce({
      workbookName: 'duplicado.csv',
      sheets: [
        {
          name: 'Datos',
          rows: [
            ['NIS', 'NIS'],
            ['100', '200'],
          ],
        },
      ],
      warnings: [],
    });
    const { container } = renderView();
    fireEvent.change(container.querySelector('input[accept=".csv,.xlsx,.xls"]')!, {
      target: { files: [new File(['datos'], 'duplicado.csv')] },
    });
    await screen.findByText(/Hoja «Datos»: Cabecera duplicada «NIS» en la fila 1, columnas A y B/);
    expect(screen.queryByText('1 registros cargados')).not.toBeInTheDocument();
    expect(screen.queryByText('Recordar configuración')).not.toBeInTheDocument();
  });
});
