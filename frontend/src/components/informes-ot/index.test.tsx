import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import InformesOT from './index';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const key of ['template', 'cuadro', 'photos']) localStorage.removeItem('informes-ot.last.' + key);
});

it('carga, contrasta el NIS, mueve una foto, revisa la página 3 y exporta por IPC', async () => {
  const rows = [7, 8].map((row) => ({
    row,
    revision: 'r',
    values: { OT: String(row), SGIO: '100', NIS: '0123456', Fecha: '14/05/2026' },
    photos: row === 7 ? [0] : [],
    missing: [],
    notes: [],
    iso: '2026-05-14',
  }));
  const invoke = vi.fn(async (method: string) => {
    switch (method) {
      case 'dialog_files':
        return { paths: ['C:\\libro.xlsx'] };
      case 'dialog_folder':
        return { paths: ['C:\\dia\\TRAMO 1\\100_1.jpg'] };
      case 'informes_ot_review':
        return { rows };
      case 'local_thumbnail':
        return { dataUrl: 'data:image/png;base64,AA==' };
      case 'informes_ot_preview':
        return { image: 'data:image/png;base64,AA==' };
      case 'dialog_dest':
        return { paths: ['C:\\salida'] };
      case 'informes_ot_start':
        return { started: true, job_id: 'ot' };
      case 'process_status':
        return { running: false, id: 'ot', ok_count: 2, result: { folder: 'lote', errors: [], differences: 0 } };
      default:
        throw new Error(method);
    }
  });
  vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(invoke);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const { container } = render(<InformesOT />);
  for (const name of ['Plantilla del informe', 'Cuadro de ejecución', 'Carpeta de fotos']) {
    click(name);
    if (name === 'Carpeta de fotos')
      expect(container.querySelector('footer button')?.hasAttribute('disabled')).toBe(true);
    await waitFor(() => expect(screen.getByRole('button', { name }).textContent).toContain('Cambiar'));
  }
  click('Revisar');
  await screen.findByText('Faltan fotos');
  fireEvent.change(screen.getByLabelText('NIS de foto 1'), { target: { value: '1234567' } });
  expect(screen.getByText('NIS no coincide')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('NIS de foto 1'), { target: { value: '0123456' } });
  expect(screen.queryByText('NIS no coincide')).toBeNull();
  const strips = container.querySelectorAll('tbody .ot-strip');
  fireEvent.dragStart(strips[0].firstElementChild!);
  fireEvent.drop(strips[1]);
  fireEvent.click(screen.getAllByText('Página 3')[1]);
  await screen.findByAltText('Página 3 del informe');
  click('Exportar');
  click('Atrás');
  click('Exportar');
  click('Generar');
  await screen.findByText(/2 informes · 0 diferencias/);
  expect(invoke).toHaveBeenCalledWith(
    'informes_ot_start',
    expect.objectContaining({
      items: [
        { row: 7, revision: 'r', photos: [] },
        { row: 8, revision: 'r', photos: [0] },
      ],
    }),
  );
});
