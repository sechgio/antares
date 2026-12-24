import './setupDialog';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import InformesOT from './index';
import { otApi } from '../../api/informesOtApi';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
      case 'informes_ot_default_template':
        return { template: null };
      case 'dialog_files':
        return { paths: ['C:\\libro.xlsx'] };
      case 'dialog_folder':
        return { paths: ['C:\\dia\\TRAMO 1\\100_1.jpg'] };
      case 'informes_ot_review':
        return { rows };
      case 'local_thumbnail':
      case 'local_image_data_url':
        return { dataUrl: 'data:image/png;base64,AA==' };
      case 'informes_ot_preview':
        return { first_pages: ['primera', 'segunda'], image: 'data:image/png;base64,AA==' };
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
  await screen.findByText(/Arrastra la plantilla y el cuadro/);
  expect(screen.getByText('Falta la plantilla local')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Exportar' }).hasAttribute('disabled')).toBe(true);
  for (const name of ['Plantilla del informe', 'Cuadro de detalle', 'Carpeta de fotos']) {
    click(name);
    if (name === 'Carpeta de fotos')
      expect(container.querySelector('footer button')?.hasAttribute('disabled')).toBe(true);
    await waitFor(() =>
      expect(screen.getByRole('button', { name }).textContent).toContain(
        name === 'Carpeta de fotos' ? 'TRAMO 1' : 'libro.xlsx',
      ),
    );
    if (name === 'Cuadro de detalle') {
      expect(screen.getByRole('button', { name: 'Exportar' }).hasAttribute('disabled')).toBe(false);
      expect(screen.queryByText('Sin fotos')).toBeNull();
      expect((await screen.findByAltText('Página 1 del informe')).getAttribute('src')).toBe('primera');
      expect(screen.getByText(/SGIO_1\.jpg/)).toBeTruthy();
      click('Página 2');
      expect(screen.getByAltText('Página 2 del informe').getAttribute('src')).toBe('segunda');
      expect(invoke.mock.calls.filter(([method]) => method === 'informes_ot_preview')).toHaveLength(1);
    }
  }
  await screen.findByAltText('Página 3 del informe');
  expect(screen.queryByRole('table')).toBeNull();
  await screen.findByText('Faltan fotos');
  const documentView = screen.getByRole('region', { name: 'Documento A4' });
  expect(
    within(documentView)
      .getAllByRole('img')
      .map((img) => img.getAttribute('alt')),
  ).toEqual(['Página 1 del informe', 'Página 2 del informe', 'Página 3 del informe']);
  expect(screen.getByRole('button', { name: 'Página 1', pressed: true })).toBeTruthy();
  Object.defineProperty(documentView, 'clientHeight', { value: 600 });
  Object.defineProperty(documentView, 'scrollHeight', { value: 1800 });
  fireEvent.scroll(documentView, { target: { scrollTop: 600 } });
  expect(screen.getByRole('button', { name: 'Página 2', pressed: true })).toBeTruthy();
  click('Página 3');
  expect(documentView.scrollTop).toBe(1200);
  click('Página 1');
  expect(documentView.scrollTop).toBe(0);
  expect(invoke).toHaveBeenCalledWith(
    'informes_ot_preview',
    expect.objectContaining({
      full_document: true,
      pdf_preview: true,
      items: [{ row: 7, revision: 'r', photos: [0] }],
    }),
  );
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: '8888' } });
  expect(screen.queryByAltText('Página 3 del informe')).toBeNull();
  click('Limpiar filtros');
  fireEvent.change(search, { target: { value: '8' } });
  expect(screen.queryByLabelText('NIS de foto 1')).toBeNull();
  expect(screen.queryByText(/Sin asignar/)).toBeNull();
  click('Organizar fotos y órdenes');
  fireEvent.click(screen.getByLabelText('Marcar todas las OT visibles'));
  fireEvent.change(search, { target: { value: '' } });
  click('OT siguiente');
  expect((screen.getByLabelText('Marcar OT 8') as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByLabelText('Marcar OT 8'));
  click('OT anterior');
  expect((screen.getByLabelText('Marcar OT 7') as HTMLInputElement).checked).toBe(false);
  await screen.findByAltText('Página 3 del informe');
  click('Página 3');
  fireEvent.change(screen.getByLabelText('NIS de foto 1'), { target: { value: '1234567' } });
  expect(screen.getByText('NIS no coincide')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('NIS de foto 1'), { target: { value: '0123456' } });
  expect(screen.queryByText('NIS no coincide')).toBeNull();
  click('Organizar fotos y órdenes');
  expect(screen.queryByLabelText('NIS de foto 1')).toBeNull();
  click('Organizar fotos y órdenes');
  expect((screen.getByLabelText('NIS de foto 1') as HTMLInputElement).value).toBe('0123456');
  expect(screen.queryByText('Quitar asignación')).toBeNull();
  expect(screen.queryByText('Soltar aquí')).toBeNull();
  const strip = container.querySelector('.ot-controls > .ot-strip')!;
  const target = screen.getByRole('button', { name: 'OT 8 · SGIO 100 · Fila 8' });
  fireEvent.click(strip.querySelector('button')!);
  await screen.findByAltText('Foto ampliada');
  const photoView = screen.getByRole('region', { name: 'Foto original' });
  fireEvent.wheel(photoView, { deltaY: -120, ctrlKey: true });
  expect(screen.getByRole('button', { name: 'Ajustar página' }).textContent).toBe('120%');
  click('Cerrar foto');
  expect(screen.queryByAltText('Foto ampliada')).toBeNull();
  expect(screen.getByRole('button', { name: 'Ajustar página' }).textContent).toBe('100%');
  expect(screen.getByRole('button', { name: 'Página 3', pressed: true })).toBeTruthy();
  fireEvent.dragStart(strip.firstElementChild!);
  fireEvent.drop(target);
  expect(screen.getByText('OT 8', { selector: 'strong' })).toBeTruthy();
  await screen.findByAltText('Página 3 del informe');
  expect(screen.getByRole('button', { name: 'Página 3', pressed: true })).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    'informes_ot_preview',
    expect.objectContaining({
      items: [{ row: 8, revision: 'r', photos: [0] }],
    }),
  );
  click('Deshacer movimiento');
  expect(screen.getByText('OT 7', { selector: 'strong' })).toBeTruthy();
  await screen.findByRole('button', { name: 'Página 3', pressed: true });
  expect(strip.querySelector('button')).toBeTruthy();
  fireEvent.dragStart(strip.firstElementChild!);
  fireEvent.drop(target);
  fireEvent.click(screen.getByRole('button', { name: 'Exportar' }), { detail: 1 });
  await screen.findByRole('button', { name: 'Generar' });
  expect(container.querySelector('.ot-export')).toHaveAttribute('data-enter', 'true');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Atrás' }).hasAttribute('disabled')).toBe(false));
  for (const [group, initial, next] of [
    ['Formato', 'PDF y XLSX', 'PDF'],
    ['Modo', 'Individual', 'Consolidado'],
    ['Destino', 'Carpeta', 'ZIP'],
  ]) {
    const options = within(screen.getByRole('group', { name: group }));
    expect(options.getByRole('button', { name: initial, pressed: true })).toBeTruthy();
    fireEvent.click(options.getByRole('button', { name: next }));
    expect(options.getByRole('button', { name: next, pressed: true })).toBeTruthy();
  }
  expect(screen.getByLabelText('Máximo por parte (MB)')).toBeTruthy();
  click('Carpeta');
  expect(screen.queryByLabelText('Máximo por parte (MB)')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Atrás' }), { detail: 1 });
  expect(container.querySelector('.ot-files')).toHaveAttribute('data-enter', 'true');
  click('Exportar');
  expect(container.querySelector('.ot-export')).not.toHaveAttribute('data-enter', 'true');
  expect((await screen.findByRole('switch', { name: 'Vista previa en vivo' })).getAttribute('aria-checked')).toBe(
    'false',
  );
  click('Generar');
  const result = await screen.findByText('2 informes generados');
  expect(result.classList.contains('sr-only')).toBe(true);
  expect(screen.queryByText(/0 diferencias|· lote/)).toBeNull();
  expect(invoke).toHaveBeenCalledWith(
    'informes_ot_start',
    expect.objectContaining({
      format: 'pdf',
      mode: 'consolidated',
      zip: false,
      items: [
        { row: 7, revision: 'r', photos: [] },
        { row: 8, revision: 'r', photos: [0] },
      ],
    }),
  );
  expect(invoke).not.toHaveBeenCalledWith('informes_ot_start', expect.objectContaining({ live_preview: true }));
});

it('muestra solo la carpeta de fotos activa y permite quitarla y volver a cargarla', async () => {
  vi.spyOn(otApi, 'defaultTemplate').mockResolvedValue({
    name: 'local.xlsx',
    token: 't',
    expiresAt: Date.now() + 60000,
  });
  const invoke = vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(async (method) => {
    if (method === 'dialog_folder') return { paths: ['C:\\lote\\007_1.jpg', 'C:\\lote\\007_2.jpg'] };
    throw new Error(method);
  });
  render(<InformesOT />);
  await screen.findByText('Selecciona el cuadro de detalle.');
  const folder = () => screen.getByRole('button', { name: 'Carpeta de fotos' });
  fireEvent.click(folder());
  await screen.findByText('lote');
  expect(folder().textContent).toContain('2 fotos');
  fireEvent.click(screen.getByRole('button', { name: 'Quitar fotos' }));
  await waitFor(() => expect(folder().hasAttribute('disabled')).toBe(false));
  expect(screen.queryByText('lote')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Quitar fotos' })).toBeNull();
  fireEvent.click(folder());
  await screen.findByText('lote');
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('usa la plantilla local sin pedirla y recorre las OT filtradas a pantalla completa', async () => {
  const rows = [7, 8, 9].map((row) => ({
    row,
    revision: 'r',
    values: { OT: row === 8 ? '55' : '22', SGIO: String(100 + row), ID: 'A-00' + row },
    photos: [],
    missing: [],
    notes: [],
    iso: '',
  }));
  const invoke = vi.fn(async (method: string) => {
    switch (method) {
      case 'informes_ot_default_template':
        return { template: { name: 'local.xlsx', token: 'credencial', expiresAt: Date.now() + 60000 } };
      case 'dialog_files':
        return { paths: ['manual.xlsx'] };
      case 'informes_ot_review':
        return { rows };
      case 'informes_ot_preview':
        return { first_pages: ['inicio', 'detalle'], image: 'fotos' };
      case 'informes_ot_fullscreen':
        return { fullscreen: true };
      default:
        throw new Error(method);
    }
  });
  vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(invoke);
  render(<InformesOT />);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  expect(screen.queryByRole('button', { name: 'Plantilla del informe' })).toBeNull();
  await screen.findByText('Selecciona el cuadro de detalle.');
  expect(screen.queryByText(/Plantilla del informe|Predeterminada|local.xlsx/)).toBeNull();
  const sources = within(screen.getByRole('region', { name: 'Archivos' }));
  expect(sources.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
    'Cuadro de detalle',
    'Carpeta de fotos',
  ]);
  click('Cuadro de detalle');
  await screen.findByAltText('Página 1 del informe');
  expect(invoke).toHaveBeenCalledWith('informes_ot_review', {
    template: 'credencial',
    cuadro: 'manual.xlsx',
    files: [],
  });
  expect(invoke.mock.calls.filter(([name]) => name === 'dialog_files')).toHaveLength(1);
  expect(screen.getByText(/ID_1\.jpg/)).toBeTruthy();
  expect(screen.queryByText('OK')).toBeNull();
  click('Seleccionar órdenes');
  const list = screen.getByLabelText('Marcar todas las OT visibles').closest('.ot-order-list')!;
  expect(list.querySelectorAll('.ot-targets button')).toHaveLength(3);
  expect(list.contains(screen.getByRole('button', { name: 'Exportar' }))).toBe(false);
  const all = screen.getByLabelText('Marcar todas las OT visibles');
  const row = screen.getByRole('checkbox', { name: 'Marcar OT 22 · ID A-009 · Fila 9' });
  fireEvent.click(row);
  expect(row).toBeChecked();
  expect(all).toBePartiallyChecked();
  expect(screen.getByLabelText('Marcar OT 22')).not.toBeChecked();
  expect(screen.getByRole('button', { name: 'OT 22 · ID A-007 · Fila 7', current: true })).toBeTruthy();
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'A-007' } });
  expect(all).not.toBePartiallyChecked();
  fireEvent.click(all);
  expect(all).toBeChecked();
  expect(screen.getByLabelText('Marcar OT 22')).toBeChecked();
  fireEvent.click(all);
  fireEvent.change(search, { target: { value: '' } });
  const remaining = screen.getByLabelText('Marcar OT 22 · ID A-009 · Fila 9');
  expect(remaining).toBeChecked();
  expect(screen.getByText('1 marcada')).toBeTruthy();
  click('OT 22 · ID A-009 · Fila 9');
  expect(screen.getByLabelText('Marcar OT 22')).toBeChecked();
  fireEvent.click(remaining);
  expect(remaining).not.toBeChecked();
  expect(screen.getByLabelText('Marcar OT 22')).not.toBeChecked();
  click('OT 22 · ID A-007 · Fila 7');
  expect(all).not.toBePartiallyChecked();
  click('Seleccionar órdenes');
  expect(list.isConnected).toBe(false);
  expect(screen.queryByLabelText('Inicio del lote')).toBeNull();
  click('Filtros');
  expect(screen.getByLabelText('Inicio del lote')).toBeTruthy();
  click('Filtros');
  expect(screen.queryByLabelText('Inicio del lote')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'a-008' } });
  expect(screen.getByText('1 de 3 OT')).toBeTruthy();
  expect(screen.getByText(/ID A-008 · SGIO/, { selector: 'summary span' })).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '22' } });
  click('Página 2');
  click('Pantalla completa');
  const dialog = screen.getByRole('dialog');
  expect(invoke).toHaveBeenCalledWith('informes_ot_fullscreen', { enabled: true });
  expect(within(dialog).getByText('Informe 1 de 2')).toBeTruthy();
  fireEvent.keyDown(dialog, { key: 'ArrowRight' });
  await within(dialog).findByAltText('Página 2 del informe');
  expect(within(dialog).getByTitle('Fila 9').textContent).toContain('ID A-009');
  expect(within(dialog).getByRole('button', { name: 'Informe siguiente' }).hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
  expect(within(dialog).getByTitle('Fila 7').textContent).toContain('ID A-007');
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(invoke).toHaveBeenCalledWith('informes_ot_fullscreen', { enabled: false });
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Pantalla completa');
  expect(screen.getByText('OT 22', { selector: 'strong' })).toBeTruthy();
  await screen.findByRole('button', { name: 'Página 2', pressed: true });
});

it('renueva el permiso caducado y avisa si falta la copia local', async () => {
  const inputs = { template: { name: 'local.xlsx', token: 'anterior', expiresAt: 1 }, cuadro: 'q.xlsx', files: [] };
  const invoke = vi
    .spyOn(window.electronAPI!, 'invoke')
    .mockResolvedValueOnce({ template: { ...inputs.template, token: 'nuevo' } })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ template: null });
  await otApi.review(inputs);
  expect(invoke).toHaveBeenCalledWith('informes_ot_review', expect.objectContaining({ template: 'nuevo' }));
  await expect(otApi.review(inputs)).rejects.toThrow(/ya no está disponible/);
});

it.each(['Automático', 'Uno a uno'])('sigue el lote por fila y conserva la página en modo %s', async (mode) => {
  let blob = 0;
  URL.createObjectURL = vi.fn(() => 'blob:ot-' + ++blob);
  URL.revokeObjectURL = vi.fn();
  const rows = [7, 8].map((row) => ({
    row,
    revision: 'r',
    values: { OT: '22', SGIO: String(100 + row) },
    photos: [],
    missing: [],
    notes: [],
    iso: '',
  }));
  let notify!: Parameters<NonNullable<typeof window.electronAPI>['onNotify']>[0];
  let finished = false;
  const unsubscribe = vi.fn();
  vi.spyOn(window.electronAPI!, 'onNotify').mockImplementation((callback) => {
    notify = callback;
    return unsubscribe;
  });
  const invoke = vi.fn(async (method: string) => {
    if (method === 'informes_ot_default_template') return { template: null };
    if (method === 'informes_ot_fullscreen') return { fullscreen: true };
    if (method === 'dialog_files') return { paths: ['c.xlsx'] };
    if (method === 'dialog_dest') return { paths: ['destino'] };
    if (method === 'informes_ot_review') return { rows };
    if (method === 'informes_ot_preview') return { image: 'foto' };
    if (method === 'informes_ot_start') return { started: true, job_id: 'nuevo' };
    if (method === 'process_status')
      return {
        id: 'nuevo',
        running: !finished,
        progress: finished ? 100 : 50,
        result: finished ? { folder: 'C:\\prueba\\informes', differences: 1 } : undefined,
      };
    throw new Error(method);
  });
  vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(invoke);
  render(<InformesOT />);
  await screen.findByText(/Arrastra la plantilla y el cuadro/);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  for (const name of ['Plantilla del informe', 'Cuadro de detalle']) {
    click(name);
    await waitFor(() => expect(screen.getByRole('button', { name }).textContent).toContain('c.xlsx'));
  }
  expect(screen.queryByRole('table')).toBeNull();
  await screen.findByText('1 / 2');
  click('OT siguiente');
  fireEvent.click(screen.getByLabelText('Marcar OT 22'));
  click('Exportar');
  const toggle = await screen.findByRole('switch', { name: 'Vista previa en vivo' });
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  click(mode);
  click('Generar');
  const panel = within(await screen.findByRole('complementary', { name: 'Vista previa en vivo' }));
  fireEvent.click(panel.getByRole('button', { name: 'Pantalla completa' }));
  const viewer = panel.getByRole('dialog');
  expect(within(viewer).getByText(/Esperando el primer informe/)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    'informes_ot_start',
    expect.objectContaining({ live_preview: true, pdf_preview: true }),
  );
  const send = (job: string, row: number) =>
    act(() =>
      notify(`job.${job}.preview`, {
        row,
        pages: [1, 2, 3].map((n) => `data:image/jpeg;base64,${row}${n}`),
      }),
    );
  send('anterior', 7);
  expect(panel.queryByRole('img')).toBeNull();
  act(() => notify('job.nuevo.preview', { error: 'Excel no disponible' }));
  expect(panel.getByRole('alert').textContent).toContain('Excel no disponible');
  send('nuevo', 8);
  expect(panel.queryByRole('alert')).toBeNull();
  expect(panel.getByText('Informe 1 de 2')).toBeTruthy();
  expect(panel.getByRole('button', { name: 'Informe siguiente' }).hasAttribute('disabled')).toBe(true);
  expect(panel.getByRole('region', { name: 'Documento A4' })).toBeTruthy();
  expect(panel.getByRole('dialog')).toBe(viewer);
  click('Página 2');
  click('Ampliar página');
  click('Ajustar página');
  if (mode === 'Automático') click('Pausar vista');
  send('nuevo', 7);
  expect(panel.getByAltText('Página 2 del informe').getAttribute('src')).toBe('blob:ot-2');
  expect(panel.getByText(/SGIO 108/)).toBeTruthy();
  click('Reanudar');
  expect(panel.getByAltText('Página 2 del informe').getAttribute('src')).toBe('blob:ot-5');
  expect(panel.getByText(/SGIO 107/)).toBeTruthy();
  click('Informe anterior');
  expect(panel.getByText('Informe 1 de 2')).toBeTruthy();
  expect(panel.getByAltText('Página 2 del informe').getAttribute('src')).toBe('blob:ot-2');
  click('Informe siguiente');
  expect(panel.getByText('Informe 2 de 2')).toBeTruthy();
  click('Salir de pantalla completa');
  expect(panel.queryByRole('dialog')).toBeNull();
  const reports = panel.getByRole('group', { name: 'Informes' });
  expect(reports.closest('.ot-bar')).toBeTruthy();
  expect(within(reports).getByText('OT 22')).toBeTruthy();
  expect(within(reports).getByText('Informe 2 de 2').closest('.sr-only')).toBeTruthy();
  expect(
    within(reports)
      .getByText(/SGIO 107/)
      .closest('.sr-only'),
  ).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith('process_cancel', expect.anything());
  finished = true;
  await waitFor(() => expect(unsubscribe).toHaveBeenCalled());
  expect(screen.getByText('1 diferencia en la verificación.').getAttribute('role')).toBe('alert');
  expect(screen.queryByText(/C:\\prueba/)).toBeNull();
  expect(panel.queryByRole('button', { name: 'Reanudar' })).toBeNull();
  click('Informe anterior');
  expect(panel.getByText('Informe 1 de 2')).toBeTruthy();
  click('Atrás');
  expect(screen.queryByRole('complementary', { name: 'Vista previa en vivo' })).toBeNull();
  expect(screen.getByText(/SGIO 108 · NIS/, { selector: 'summary span' })).toBeTruthy();
  expect((screen.getByLabelText('Marcar OT 22') as HTMLInputElement).checked).toBe(true);
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(6);
});
