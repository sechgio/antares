import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { otApi } from '../../api/informesOtApi';
import { systemApi } from '../../api/systemApi';
import InformesOT from './index';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function pick(label: string, action: 'Hoy' | 'Borrar') {
  const trigger = screen.getByRole('button', { name: label });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  const calendar = screen.getByRole('dialog', { name: label });
  fireEvent.click(within(calendar).getByRole('button', { name: action }));
  expect(screen.queryByRole('dialog', { name: label })).toBeNull();
  expect(trigger).toHaveFocus();
  expect(trigger.textContent).toMatch(action === 'Hoy' ? /^\d{2}\/\d{2}\/\d{4}$/ : /^dd\/mm\/aaaa$/);
}

it('selecciona y borra fechas en el lote y la exportación sin cambiar el rango por OT', async () => {
  vi.spyOn(otApi, 'defaultTemplate').mockResolvedValue({
    name: 'local.xlsx',
    token: 't',
    expiresAt: Date.now() + 60000,
  });
  vi.spyOn(systemApi, 'dialogFiles').mockResolvedValue({ paths: ['lote.xlsx'], file_tokens: [] });
  vi.spyOn(otApi, 'review').mockResolvedValue({
    rows: ['2000-01-01', '2100-01-01'].map((iso, i) => ({
      row: i + 1,
      revision: 'r',
      values: { OT: String(i + 1) },
      photos: [],
      missing: [],
      notes: [],
      iso,
    })),
  });
  vi.spyOn(otApi, 'preview').mockResolvedValue({ first_pages: ['inicio', 'detalle'], image: 'fotos' });
  render(<InformesOT />);
  await screen.findByText('Selecciona el cuadro de detalle.');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('Cuadro de detalle');
  await screen.findByAltText('Página 1 del informe');
  click('Filtros');
  pick('Inicio del lote', 'Hoy');
  expect(screen.getByText('Fecha fuera del lote')).toBeTruthy();
  pick('Inicio del lote', 'Borrar');
  expect(screen.queryByText('Fecha fuera del lote')).toBeNull();
  pick('Fin del lote', 'Hoy');
  pick('Fin del lote', 'Borrar');
  click('Exportar');
  click('Alcance');
  fireEvent.click(await screen.findByRole('option', { name: 'Rango de fechas' }));
  for (const label of ['Desde', 'Hasta']) {
    pick(label, 'Hoy');
    expect(screen.getByText('1 de 2 OT')).toBeTruthy();
    pick(label, 'Borrar');
    expect(screen.getByText('2 OT')).toBeTruthy();
  }
  click('Alcance');
  fireEvent.click(await screen.findByRole('option', { name: 'Rango de OT' }));
  expect(screen.getByRole('textbox', { name: 'Desde' })).toBeTruthy();
  expect(screen.getByRole('textbox', { name: 'Hasta' })).toBeTruthy();
});
