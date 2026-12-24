import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { otApi, type OtStatus } from '../../api/informesOtApi';
import { systemApi } from '../../api/systemApi';
import InformesOT from './index';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('muestra el progreso real, permite cancelar y restaura las acciones del lote', async () => {
  const status: OtStatus = {
    id: 'lote',
    running: true,
    progress: 2,
    current_file: 'INFORME 0001 - SGIO 12345678',
    ok_count: 0,
  };
  vi.spyOn(otApi, 'defaultTemplate').mockResolvedValue({
    name: 'local.xlsx',
    token: 't',
    expiresAt: Date.now() + 60000,
  });
  vi.spyOn(systemApi, 'dialogFiles').mockResolvedValue({ paths: ['lote.xlsx'], file_tokens: [] });
  vi.spyOn(systemApi, 'dialogDest').mockResolvedValue({ paths: ['destino'], file_tokens: [] });
  vi.spyOn(otApi, 'review').mockResolvedValue({
    rows: [{ row: 1, revision: 'r', values: { OT: '1' }, photos: [], missing: [], notes: [], iso: '' }],
  });
  vi.spyOn(otApi, 'preview').mockResolvedValue({ first_pages: ['inicio', 'detalle'], image: 'fotos' });
  vi.spyOn(otApi, 'start').mockResolvedValue({ started: true, job_id: status.id });
  vi.spyOn(otApi, 'status').mockImplementation(async () => ({ ...status }));
  const cancel = vi
    .spyOn(otApi, 'cancel')
    .mockResolvedValueOnce({ cancelled: false })
    .mockResolvedValue({ cancelled: true });
  render(<InformesOT />);
  await screen.findByText('Selecciona el cuadro de detalle.');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('Cuadro de detalle');
  await screen.findByAltText('Página 1 del informe');
  click('Exportar');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Generar' })).toBeEnabled());
  click('Generar');
  const progress = await screen.findByRole('progressbar', { name: 'Progreso del lote' });
  expect(progress.closest('footer')).toHaveTextContent('Informe 0001 · SGIO 12345678');
  expect(progress).toHaveAttribute('aria-valuenow', '2');
  expect(screen.queryByRole('button', { name: 'Generar' })).toBeNull();
  status.progress = 100;
  status.current_file = 'Preparando archivos';
  await waitFor(() => expect(progress.closest('footer')).toHaveTextContent('Preparando archivos'));
  expect(progress).toHaveAttribute('aria-valuenow', '100');
  click('Cancelar exportación');
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cancelar');
  click('Cancelar exportación');
  expect(cancel).toHaveBeenCalledWith(status.id);
  expect(screen.getByRole('button', { name: 'Cancelar exportación' })).toBeDisabled();
  expect(await screen.findByText('Cancelando…')).toBeTruthy();
  status.running = false;
  status.result = { cancelled: true };
  await screen.findByText('Lote cancelado.');
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByRole('button', { name: 'Generar' })).toBeEnabled();
  click('Atrás');
  expect(screen.queryByText('Lote cancelado.')).toBeNull();
});
