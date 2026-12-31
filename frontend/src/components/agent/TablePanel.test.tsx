import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { chartToMermaid, parseChartSpec } from '../../../../shared/chart-spec.js';
import { parseTablePanel } from './panelSchemas';
import { TablePanel, tableTsv } from './TablePanel';
import { csv, tableChart, workbook } from './tableExport';

function dataset(count: number) {
  return parseTablePanel({
    columns: ['Zona', { name: 'Metros', type: 'number', unit: 'm' }],
    rows: Array.from({ length: count }, (_, i) => [i % 2 ? 'Este' : 'Oeste', 2]),
    totals: ['Total', count * 2],
    source: 'visitas.csv',
    footnote: 'Medición en campo',
    chart: { label: 0, value: 1, order: 'desc', valueLabels: true },
  })!;
}

it.each([5, 500])('mantiene la tabla y el gráfico sincronizados al filtrar %i filas', async (count) => {
  const props = dataset(count);
  const { container } = render(<TablePanel props={props} />);
  expect(container.querySelectorAll('tbody tr')).toHaveLength(Math.min(count, 8));
  expect(screen.getByRole('columnheader', { name: 'Metros (m)' })).toHaveClass('is-numeric');
  expect(screen.getByText('Medición en campo')).toBeVisible();
  expect(container.querySelector('tfoot')).toHaveTextContent('Total' + count * 2);
  const chart = tableChart(props, props.rows)!;
  expect(chart.series[0].data.reduce((a, b) => a + b)).toBe(count * 2);
  expect(chart.order).toBe('desc');
  fireEvent.change(screen.getByLabelText('Filtrar filas'), { target: { value: 'oeste' } });
  const sum = Math.ceil(count / 2) * 2;
  expect(container.querySelector('tfoot')).toHaveTextContent('Total' + sum);
  expect(screen.getByRole('img')).toHaveAccessibleName(new RegExp('Oeste ' + sum));
  await waitFor(() => expect(container.querySelectorAll('.pele-series rect')).toHaveLength(1));
  expect(container.querySelector('.pele-series text')).toHaveTextContent(sum + ' m');
  fireEvent.change(screen.getByLabelText('Filtrar filas'), { target: { value: '' } });
  expect(container.querySelector('tfoot')).toHaveTextContent('Total' + count * 2);
});

it('ordena todas las series, conserva la unidad y cubre el máximo sin recortar barras', () => {
  const chart = parseChartSpec(
    JSON.stringify({
      labels: ['A', 'B'],
      series: [{ data: [5, 20.5] }, { data: [2, 1] }],
      alt: 'El distrito B lidera',
      order: 'desc',
      valueLabels: true,
      unit: 'm',
      source: 'Bitácora',
    }),
  )!;
  expect(chart.labels).toEqual(['B', 'A']);
  expect(chart.series.map((s) => s.data)).toEqual([
    [20.5, 5],
    [1, 2],
  ]);
  expect(chart).toMatchObject({ unit: 'm', source: 'Bitácora', valueLabels: true, alt: 'El distrito B lidera' });
  expect(chartToMermaid(chart)).toMatch(/y-axis 0 --> (?:25|30)/);
  expect(chartToMermaid({ ...chart, series: [{ name: 'Sin avance', data: [0, 0] }] })).toContain('y-axis 0 --> 1');
});

it('exporta filas como datos, sin convertir cadenas en fórmulas de Excel', async () => {
  const rows = [['=1+2', '  @x', '-1', 'A&B', 20.5, -5, null]];
  expect(csv(rows)).toContain(`"'=1+2","'  @x","'-1","A&B","20.5","-5",""`);
  expect(tableTsv(['Dato'], [['=A1']])).toBe("Dato\n'=A1");
  const parts = unzipSync(await workbook(rows));
  const xml = strFromU8(parts['xl/worksheets/sheet1.xml']);
  expect(xml).toContain('>=1+2</t>');
  expect(xml).toContain('A&amp;B');
  expect(xml).toContain('<v>20.5</v>');
  expect(xml).not.toContain('<f>');
});

it('presenta fechas, importes y enlaces HTTPS válidos', () => {
  const { container } = render(
    <TablePanel
      props={{
        columns: [
          { name: 'Fecha', type: 'date' },
          { name: 'Precio', type: 'currency', unit: 'PEN' },
          { name: 'Ficha', type: 'link' },
        ],
        rows: [
          ['2026-07-01', 12, 'https://example.org/'],
          ['2026-02-31', null, 'javascript:alert(1)'],
        ],
      }}
    />,
  );
  expect(container.querySelector('time')).toHaveAttribute('datetime', '2026-07-01');
  expect(screen.getByText('2026-02-31')).toBeVisible();
  expect(screen.getByText('12,00')).toHaveClass('is-numeric');
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.org/');
});

it('muestra la advertencia de muestra y descarga los datos filtrados en CSV y SVG', async () => {
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local');
  try {
    const props = { ...dataset(5), sample: true };
    const { container } = render(<TablePanel props={props} />);
    expect(screen.getByRole('status')).toHaveTextContent('Muestra de datos');
    fireEvent.change(screen.getByLabelText('Filtrar filas'), { target: { value: 'oeste' } });
    fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
    expect(download).toHaveBeenCalledOnce();
    const rows = await (create.mock.calls[0][0] as Blob).text();
    expect(rows.split('\r\n')).toEqual(['"Zona","Metros (m)"', ...Array(3).fill('"Oeste","2"'), '"Total","6"']);
    await waitFor(() => expect(container.querySelector('.pele-series text')).toHaveTextContent('6 m'));
    fireEvent.click(screen.getByRole('button', { name: 'Descargar SVG' }));
    const svg = await (create.mock.calls[1][0] as Blob).text();
    expect(svg).toContain('<svg');
    expect(svg).toContain('6 m');
    expect(svg).not.toContain('<script');
  } finally {
    download.mockRestore();
    create.mockRestore();
  }
});
