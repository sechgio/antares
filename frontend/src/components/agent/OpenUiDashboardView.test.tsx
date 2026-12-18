import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import MessageMarkdown from './MessageMarkdown';
import { parseOpenUiDashboard } from './openUiDashboard';

const board =
  'root = Dashboard("Avance de obra", [Metric("Listos", "2 de 3"), Table("Partidas", ["Zona", "Pendientes"], [["Norte", 1], ["Sur", null]])])';
const fenced = (source: string) => '\x60\x60\x60openui\n' + source + '\n\x60\x60\x60';

it('mantiene Markdown, muestra el panel cuando cierra el bloque y filtra la tabla localmente', async () => {
  const opening = 'Informe de hoy.\n\n' + fenced(board).slice(0, -3);
  const { rerender } = render(<MessageMarkdown dashboards streaming text={opening} />);
  expect(screen.getByText('Informe de hoy.')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Generando panel de resumen');
  expect(screen.queryByRole('table')).toBeNull();

  rerender(<MessageMarkdown dashboards streaming text={opening + '\x60\x60\x60'} />);
  await waitForVisualModule();
  const dashboard = screen.getByRole('region', { name: 'Avance de obra' });
  expect(within(dashboard).getByText('2 de 3')).toBeInTheDocument();
  fireEvent.change(within(dashboard).getByRole('textbox', { name: 'Filtrar filas' }), { target: { value: 'Sur' } });
  expect(within(dashboard).queryByText('Norte')).toBeNull();
  expect(within(dashboard).getByText('Sur')).toBeInTheDocument();

  rerender(<MessageMarkdown dashboards text={opening + '\x60\x60\x60\n\nListo.'} />);
  expect(screen.getByText('Listo.')).toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: 'Avance de obra' })).queryByText('Norte')).toBeNull();
});

it('muestra el bloque como código fuera de una respuesta habilitada', () => {
  render(<MessageMarkdown text={fenced(board)} />);
  expect(screen.queryByRole('region', { name: 'Avance de obra' })).toBeNull();
  expect(screen.getByText(board)).toBeInTheDocument();
});

it('mantiene el bloque incompleto legible al terminar el turno sin cierre', () => {
  render(<MessageMarkdown dashboards text={fenced(board).slice(0, -3)} />);
  expect(screen.getByText(board)).toBeInTheDocument();
  expect(screen.queryByRole('status')).toBeNull();
});

it('muestra el original en lugar de renderizar un componente desconocido', async () => {
  const source = 'root = Dashboard("Resumen", [Unknown("texto")])';
  render(<MessageMarkdown dashboards text={fenced(source)} />);
  expect(await screen.findByText(source)).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Resumen' })).toBeNull();
});

it.each([
  'root = Dashboard("X", [Metric("A", @OpenUrl("https://example.test"))])',
  board + '\nextra = Query("documentos")',
  board + ' texto',
  'root = Dashboard("X", [Table("Y", ["A","B"], [[1]])])',
  'root = Dashboard("X", [' + Array.from({ length: 9 }, () => 'Metric("A","B")').join(',') + '])',
  'root = Dashboard("X", [Metric("A", "' + 'x'.repeat(16_384) + '")])',
])('rechaza expresiones activas, datos incompatibles o fuera de presupuesto', (source) => {
  expect(parseOpenUiDashboard(source)).toBeNull();
});

it('muestra texto con etiquetas como texto, sin interpretarlo como HTML', async () => {
  const { container } = render(
    <MessageMarkdown dashboards text={fenced('root = Dashboard("X", [Metric("HTML", "<b>literal</b>")])')} />,
  );
  expect(await screen.findByText('<b>literal</b>')).toBeInTheDocument();
  expect(container.querySelector('b')).toBeNull();
});

async function waitForVisualModule() {
  await act(async () => { await vi.dynamicImportSettled(); });
}

it('usa el renderer Pele y conserva una tabla accesible de los valores reales', async () => {
  const source = 'root = Dashboard("Obra", [BarChart("Cerradas por día", "Órdenes", ["Lun", "Mar"], [8, 12])])';
  const { container } = render(<MessageMarkdown dashboards text={fenced(source)} />);
  const chart = await screen.findByRole('region', { name: 'Cerradas por día' });
  await waitForVisualModule();
  const data = await within(chart).findByRole('table', { name: 'Cerradas por día' });
  expect(data).toHaveTextContent('Lun8');
  expect(data).toHaveTextContent('Mar12');
  await waitFor(() => expect(container.querySelectorAll('.pele-xychart .pele-series rect')).toHaveLength(2));
  expect(container.querySelector('.pele-legend-item')).toBeNull();
});

it.each([
  'BarChart("Zona", "OT", ["Norte", "Sur"], [7])',
  'BarChart("Zona", "OT", ["Norte"], ["7"])',
  'BarChart("Zona", "OT", ["Norte"], [1e99])',
])('no dibuja gráficos con valores incompletos o fuera de rango', (widget) => {
  expect(parseOpenUiDashboard('root = Dashboard("X", [' + widget + '])')).toBeNull();
});

const explore =
  'root = Dashboard("Operaciones", [Explore("Importe", "PEN", "Sector", "Cierre mensual", [["2026-01-12", "Norte", "Partida A", 250], ["2026-02-03", "Sur", "Partida B", 175], ["2026-02-04", "Norte", "Partida C", 125]])])';

it('filtra indicadores, gráficos y detalle con las mismas filas, incluso en el panel amplio', async () => {
  render(<MessageMarkdown dashboards text={fenced(explore)} />);
  const chat = within(await screen.findByRole('region', { name: 'Operaciones' }));
  expect(chat.getByText('550', { exact: false, selector: 'dd' })).toBeInTheDocument();
  fireEvent.change(chat.getByLabelText('Desde'), { target: { value: '2026-02-01' } });
  const trend = within(chat.getByRole('region', { name: 'Evolución mensual' }));
  await waitForVisualModule();
  expect(await trend.findByRole('table')).toHaveTextContent('feb 26300');
  expect(chat.queryByText('Partida A')).toBeNull();

  const opener = chat.getByRole('button', { name: 'Abrir panel' });
  opener.focus();
  fireEvent.click(opener);
  const panel = within(screen.getByRole('dialog', { name: 'Operaciones' }));
  expect(panel.getByLabelText('Desde')).toHaveValue('2026-02-01');
  fireEvent.click(panel.getByRole('button', { name: 'Ver detalle: Norte' }));
  expect(panel.getByRole('combobox', { name: 'Sector' })).toHaveValue('Norte');
  expect(panel.getByRole('combobox', { name: 'Sector' })).toHaveFocus();
  expect(panel.getByText('Total · Importe').nextElementSibling).toHaveTextContent('125 PEN');
  expect(panel.getByText('Partida C')).toBeInTheDocument();
  expect(panel.queryByText('Partida B')).toBeNull();

  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(opener).toHaveFocus();
  expect(chat.getByRole('combobox', { name: 'Sector' })).toHaveValue('Norte');
  expect(chat.getByText('Partida C')).toBeInTheDocument();
});

it('muestra un estado vacío claro y restablece la selección sin consultar otra fuente', async () => {
  render(<MessageMarkdown dashboards text={fenced(explore)} />);
  const chat = within(await screen.findByRole('region', { name: 'Operaciones' }));
  fireEvent.change(chat.getByLabelText('Hasta'), { target: { value: '2026-01-01' } });
  expect(chat.getByText('No hay registros con estos filtros.')).toBeInTheDocument();
  expect(chat.queryByRole('table')).toBeNull();
  fireEvent.change(chat.getByLabelText('Desde'), { target: { value: '2026-02-01' } });
  expect(chat.getByText('La fecha de inicio debe ser anterior o igual a la fecha final.')).toBeInTheDocument();
  fireEvent.click(chat.getByRole('button', { name: 'Restablecer' }));
  expect(chat.getByText('Partida A')).toBeInTheDocument();
  expect(chat.getByText(/Cierre mensual/)).toBeInTheDocument();
  expect(chat.getByRole('button', { name: 'Restablecer' })).toBeDisabled();
});

it.each([
  explore.replace('2026-02-03', '2026-02-30'),
  explore.replace('175', '"175"'),
  explore.replace('[Explore', '[Metric("Otro", "1"), Explore'),
  explore.replace(
    '["2026-01-12", "Norte", "Partida A", 250]',
    Array.from({ length: 13 }, (_, i) => `["2026-01-12", "Grupo ${i}", "Partida", 250]`).join(','),
  ),
])('rechaza datos que no se pueden agregar sin inventar o recortar registros', (source) => {
  expect(parseOpenUiDashboard(source)).toBeNull();
});

it('muestra tarjetas de hallazgos y series comparables con sus datos accesibles', async () => {
  const source =
    'root = Dashboard("Operación", [Card("Mayor gasto", "Hallazgo", "Revisa noviembre"), ' +
    'CompareChart("Plan y ejecución", "PEN", ["Oct", "Nov"], [["Plan", [500, 700]], ["Real", [470, 820]]]), ' +
    'PieChart("Distribución", "PEN", ["Norte", "Sur"], [150, 350])])';
  render(<MessageMarkdown dashboards text={fenced(source)} />);
  expect(await screen.findByRole('heading', { name: 'Mayor gasto' })).toBeInTheDocument();
  const comparison = within(screen.getByRole('region', { name: 'Plan y ejecución' }));
  await waitForVisualModule();
  const table = await comparison.findByRole('table');
  expect(within(table).getByRole('columnheader', { name: 'Real' })).toBeInTheDocument();
  expect(within(table).getByRole('row', { name: 'Nov 700 820' })).toBeInTheDocument();
  expect(await screen.findByRole('table', { name: 'Distribución' })).toHaveTextContent('Sur350');
});

it.each([
  'PieChart("X", "PEN", ["A", "B"], [0, 0])',
  'PieChart("X", "PEN", ["A", "B"], [2, -1])',
  'CompareChart("X", "PEN", ["A", "B"], [["Plan", [2, 1]], ["Real", [2]]])',
  'LineChart("X", "PEN", ["A"], [1])',
  'Form("Enviar", [])',
])('mantiene los formatos acotados y los formularios fuera del bloque de texto', (widget) => {
  expect(parseOpenUiDashboard('root = Dashboard("X", [' + widget + '])')).toBeNull();
});

it('pagina todas las filas dentro del panel amplio sin abrir otro diálogo', async () => {
  const rows = Array.from({ length: 55 }, (_, index) => [`Fila ${index + 1}`]);
  const source = `root = Dashboard("Historial", [Table("Registros", ["Detalle"], ${JSON.stringify(rows)})])`;
  render(<MessageMarkdown dashboards text={fenced(source)} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Abrir panel' }));
  const panel = within(screen.getByRole('dialog', { name: 'Historial' }));
  expect(panel.queryByRole('button', { name: /pantalla completa/ })).toBeNull();
  expect(panel.queryByText('Fila 55')).toBeNull();
  fireEvent.click(panel.getByRole('button', { name: 'Filas siguientes' }));
  expect(panel.getByText('Fila 55')).toBeVisible();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

const prototype =
  'root = Dashboard("Borrador de órdenes", [Prototype([Screen("Resumen", [Metric("Abiertas", "3")], []), Screen("Revisión", [Card("Orden 12", "Ejemplo", "Decide el estado")], ["Aprobar", "Devolver"])])])';

it('navega y simula un prototipo local sin afectar el chat ni la aplicación', async () => {
  render(<MessageMarkdown dashboards text={fenced(prototype)} />);
  const chat = within(await screen.findByRole('region', { name: 'Borrador de órdenes' }));
  expect(chat.getByText('Abiertas')).toBeVisible();
  fireEvent.click(chat.getByRole('button', { name: 'Revisión' }));
  expect(chat.queryByText('Abiertas')).toBeNull();
  expect(chat.getByText('Orden 12')).toBeVisible();
  fireEvent.change(chat.getByLabelText('Opción de prueba'), { target: { value: 'Aprobar' } });
  fireEvent.click(chat.getByRole('button', { name: 'Simular' }));
  expect(chat.getByRole('status')).toHaveTextContent('Aprobar. No se guardaron cambios');
  fireEvent.click(chat.getByRole('button', { name: 'Vista estrecha' }));
  expect(chat.getByRole('region', { name: 'Revisión' })).toHaveAttribute('data-narrow', 'true');
  fireEvent.click(chat.getByRole('button', { name: 'Abrir panel' }));
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revisión' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

it('rechaza pantallas duplicadas y no admite prototipos recursivos', () => {
  expect(parseOpenUiDashboard(prototype.replace('"Revisión"', '"Resumen"'))).toBeNull();
  expect(parseOpenUiDashboard(prototype.replace('Metric("Abiertas", "3")', 'Prototype([])'))).toBeNull();
});

it('permite ver el dato exacto de un gráfico sin depender del puntero', async () => {
  render(
    <MessageMarkdown
      dashboards
      text={fenced('root = Dashboard("X", [BarChart("Total", "PEN", ["Ene"], [102345.678])])')}
    />,
  );
  const chart = within(await screen.findByRole('region', { name: 'Total' }));
  fireEvent.click(await chart.findByRole('button', { name: 'Ver valores' }));
  expect(chart.getByRole('button', { name: 'Ocultar valores' })).toHaveAttribute('aria-expanded', 'true');
  expect(chart.getByRole('table')).not.toHaveClass('sr-only');
  expect(chart.getByRole('cell', { name: '102345.678' })).toBeVisible();
});

it('conserva el original mientras llega el parche y muestra la revisión solo al terminar', async () => {
  const { OpenUiEditHistory } = await import('./openUiEditHistory');
  const patch =
    '\x60\x60\x60openui-edit\nbase = "Avance de obra", revision = 1\nwidget_1 = Metric("Listos", "3 de 3")\n\x60\x60\x60\n\nCambio preparado.';
  const original = { id: 1, role: 'assistant' as const, ts: 1, content: fenced(board) };
  const edit = { id: 2, role: 'assistant' as const, ts: 2, content: patch };
  const chat = (partial: boolean) => (
    <OpenUiEditHistory.Provider value={[original, { ...edit, partial }]}>
      <MessageMarkdown dashboards text={original.content} messageId={original.id} />
      <MessageMarkdown dashboards text={edit.content} messageId={edit.id} streaming={partial} />
    </OpenUiEditHistory.Provider>
  );
  const { rerender } = render(chat(true));
  expect(await screen.findByText('2 de 3')).toBeVisible();
  expect(screen.queryByText('3 de 3')).toBeNull();
  rerender(chat(false));
  expect(await screen.findByText('3 de 3')).toBeVisible();
  expect(screen.getByText('2 de 3')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Copiar referencia para otro ajuste' })).toBeVisible();
  expect(screen.getByText('Ver cambios de esta revisión').closest('details')).not.toHaveAttribute('open');
  expect(screen.getAllByText('Norte')).toHaveLength(2);
});
