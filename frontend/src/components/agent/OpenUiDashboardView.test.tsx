import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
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
  const dashboard = await screen.findByRole('region', { name: 'Avance de obra' });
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

it('usa el renderer Pele y conserva una tabla accesible de los valores reales', async () => {
  const source = 'root = Dashboard("Obra", [BarChart("Cerradas por día", "Órdenes", ["Lun", "Mar"], [8, 12])])';
  const { container } = render(<MessageMarkdown dashboards text={fenced(source)} />);
  const chart = await screen.findByRole('region', { name: 'Cerradas por día' });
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
