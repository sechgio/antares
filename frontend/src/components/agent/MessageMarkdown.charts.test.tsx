import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('html-to-image', () => ({ toBlob: vi.fn(async () => new Blob(['png'], { type: 'image/png' })) }));
import MessageMarkdown from './MessageMarkdown';
import { parseBlocks } from './markdownBlocks';
import {
  chartToMermaid,
  horizontalChart,
  niceTicks,
  parseChartSpec,
  pieSlices,
} from '../../../../shared/chart-spec.js';
import { mermaidTitle } from './ChatMermaid';
import { stubClipboard } from './__tests__/fixtures';

const chart =
  '```chart\n{"type":"bar","title":"Ventas","labels":["Ene","Feb"],"series":[{"name":"2026","data":[3,5]}]}\n```';

it('reconoce el lenguaje del bloque y marca los que siguen abiertos', () => {
  expect(parseBlocks(chart)[0]).toMatchObject({ kind: 'code', lang: 'chart' });
  expect(parseBlocks(chart)[0]).not.toHaveProperty('open');
  expect(parseBlocks('```svg\n<svg>')[0]).toMatchObject({ lang: 'svg', open: true });
});

it('dibuja un bloque chart como gráfico SVG con Pele y permite ver su código', async () => {
  const { container } = render(<MessageMarkdown text={chart} />);

  expect(await screen.findByRole('region', { name: 'Ventas' })).toBeInTheDocument();

  await waitFor(() => expect(container.querySelector('.pele-xychart')).not.toBeNull());

  expect(container.querySelectorAll('.pele-series.pele-bars rect')).toHaveLength(2);
  expect(container.querySelector('pre')).toBeNull();

  fireEvent.mouseEnter(container.querySelectorAll('.pele-series.pele-bars rect')[1]);

  expect(screen.getByRole('tooltip')).toHaveTextContent('Feb');
  expect(screen.getByRole('tooltip')).toHaveTextContent('2026');
  expect(screen.getByRole('table', { hidden: true })).toHaveTextContent('Ene3');

  fireEvent.click(screen.getByRole('button', { name: 'Código' }));

  expect(container.querySelector('pre')?.textContent).toContain('"Ventas"');
});

it('dibuja un chart pie con Pele y muestra valor y porcentaje al pasar por una porción', async () => {
  const { container } = render(
    <MessageMarkdown text={'```chart\n{"type":"pie","labels":["A","B"],"series":[{"data":[3,1]}]}\n```'} />,
  );

  expect(await screen.findByRole('region', { name: 'Gráfico' })).toBeInTheDocument();

  await waitFor(() => expect(container.querySelector('.pele-pie')).not.toBeNull());

  expect(container.querySelectorAll('.pele-slice')).toHaveLength(2);

  fireEvent.mouseEnter(container.querySelector('.pele-slice[data-id="A"]')!);
  const tooltip = screen.getByRole('tooltip');

  expect(tooltip).toHaveTextContent('A');
  expect(tooltip).toHaveTextContent('75 %');
});

it('amplía un gráfico en un diálogo y lo cierra', async () => {
  const { container } = render(<MessageMarkdown text={chart} />);
  await screen.findByRole('region', { name: 'Ventas' });
  await waitFor(() => expect(container.querySelector('.pele-xychart')).not.toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Ampliar' }));
  const dialog = screen.getByRole('dialog', { name: 'Ventas' });
  await waitFor(() => expect(dialog.querySelector('.pele-xychart')).not.toBeNull());
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar vista ampliada' }));

  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Código' }));

  expect(screen.queryByRole('button', { name: 'Ampliar' })).toBeNull();
});

it('dibuja un bloque mermaid como diagrama SVG sanitizado y explica los errores', async () => {
  const diagram = '```mermaid\nflowchart LR\n  A[Inicio] --> B[Fin]\n  click A "javascript:alert(1)"\n```';
  const { container, rerender } = render(<MessageMarkdown text={diagram} />);

  expect(await screen.findByRole('region', { name: 'Diagrama de flujo' })).toBeInTheDocument();

  await waitFor(() => expect(container.querySelector('[data-mermaid] svg')).not.toBeNull());
  const svg = container.querySelector('[data-mermaid]')!.innerHTML;

  expect(svg).toContain('Inicio');
  expect(svg).not.toMatch(/<a\b|javascript:|<script|<style/);

  rerender(<MessageMarkdown text={'```mermaid\nesto no es un diagrama\n```'} />);

  expect(await screen.findByText(/No se pudo dibujar el diagrama/)).toBeInTheDocument();
  expect(container.querySelector('pre')?.textContent).toBe('esto no es un diagrama');
});

it('titula un diagrama mermaid con su title o con su tipo', () => {
  expect(mermaidTitle('pie title Uso del agua\n  "Riego" : 70')).toBe('Uso del agua');
  expect(mermaidTitle('---\ntitle: "Flujo de aprobación"\n---\nflowchart LR\n  A --> B')).toBe('Flujo de aprobación');
  expect(mermaidTitle('%% nota\nsequenceDiagram\n  A->>B: hola')).toBe('Diagrama de secuencia');
  expect(mermaidTitle('quadrantChart\n  x-axis a --> b')).toBe('Diagrama');
});

it('convierte todas las marcas de una serie larga sin recortar los datos', async () => {
  const labels = Array.from({ length: 40 }, (_, i) => `D${i + 1}`);
  const source = JSON.stringify({
    type: 'line',
    title: 'Caudal',
    labels,
    series: [{ name: 'Q', data: labels.map((_, i) => i) }],
  });
  const { container } = render(<MessageMarkdown text={'```chart\n' + source + '\n```'} />);
  await screen.findByRole('region', { name: 'Caudal' });
  await waitFor(() => expect(container.querySelector('.pele-xychart')).not.toBeNull());

  expect(container.querySelectorAll('.pele-series.pele-line circle')).toHaveLength(40);
});

it('ajusta el eje de una línea al rango de sus datos y el de barras al cero', () => {
  const line = parseChartSpec(
    '{"type":"line","title":"pH","labels":["a","b","c"],"series":[{"name":"pH","data":[7.12,6.98,7.21]}]}',
  )!;

  expect(chartToMermaid(line)).toContain('y-axis 6.9 --> 7.3');

  const bars = parseChartSpec(
    '{"type":"bar","title":"pH","labels":["a","b","c"],"series":[{"name":"pH","data":[7.12,6.98,7.21]}]}',
  )!;

  expect(chartToMermaid(bars)).toContain('y-axis 0 --> 8');

  const negative = parseChartSpec(
    '{"type":"line","title":"n","labels":["a","b"],"series":[{"name":"n","data":[-3,8]}]}',
  )!;

  expect(chartToMermaid(negative)).toContain('y-axis -5 --> 10');
});

it('agrupa en "Otros" las porciones que repetirían color', () => {
  const labels = Array.from({ length: 10 }, (_, i) => `C${i + 1}`);
  const spec = {
    type: 'pie' as const,
    title: '',
    labels,
    series: [{ name: 'n', data: [30, 2, 20, 12, 9, 8, 7, 5, 4, 3] }],
  };

  expect(pieSlices(spec)).toEqual({
    labels: ['C1', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'Otros'],
    data: [30, 20, 12, 9, 8, 7, 5, 9],
  });
  expect(pieSlices({ ...spec, labels: labels.slice(0, 3), series: [{ name: 'n', data: [1, 2, 3] }] }).labels).toEqual([
    'C1',
    'C2',
    'C3',
  ]);
});

it('redondea los ejes a pasos legibles', () => {
  expect(niceTicks(0, 48)).toEqual([0, 20, 40, 60]);
  expect(niceTicks(-3, 9)).toEqual([-5, 0, 5, 10]);
});

it('muestra un marcador mientras el bloque se transmite y el código si queda abierto o el JSON es inválido', async () => {
  const { container, rerender } = render(<MessageMarkdown text={chart.slice(0, -3)} streaming />);

  expect(screen.getByRole('status')).toHaveTextContent('Generando gráfico…');
  expect(container.querySelector('.chat-chart-placeholder')).toBeInTheDocument();
  expect(container.querySelector('pre')).toBeNull();

  rerender(<MessageMarkdown text={chart.slice(0, -3)} />);

  expect(screen.queryByRole('status')).toBeNull();
  expect(container.querySelector('pre')?.textContent).toContain('"Ventas"');

  rerender(<MessageMarkdown text={'```chart\n{"type":"bar","labels":["a"],"series":[]}\n```'} />);
  await waitFor(() => expect(container.querySelector('pre')?.textContent).toContain('"series":[]'));

  expect(screen.getByText('No se pudo dibujar el gráfico; se muestra su código.')).toBeInTheDocument();
  expect(screen.queryByRole('img')).toBeNull();
});

it('aísla HTML y SVG en un iframe sin scripts y sanitizado', async () => {
  render(<MessageMarkdown text={'```html\n<div onclick="x()">Hola</div><script>alert(1)</script>\n```'} />);
  const frame = await screen.findByTitle('Interfaz');

  expect(frame).toHaveAttribute('sandbox', 'allow-same-origin');

  const doc = frame.getAttribute('srcdoc') ?? '';

  expect(doc).toContain('Hola');
  expect(doc).toContain("script-src 'none'");
  expect(doc).not.toMatch(/<script|onclick/);
});

it('convierte a barras horizontales cuando las etiquetas son largas', async () => {
  const source =
    '{"type":"bar","title":"Metrado por actividad","labels":["Excavación de zanjas","Relleno compactado"],"series":[{"name":"m3","data":[120,80]}]}';
  const spec = parseChartSpec(source)!;

  expect(horizontalChart(spec)).toBe(true);
  expect(chartToMermaid(spec)).toContain('xychart-beta horizontal');
  expect(
    horizontalChart({ type: 'bar', title: '', labels: ['Excavación de zanjas'], series: [{ name: 'a', data: [-1] }] }),
  ).toBe(false);
  expect(horizontalChart({ type: 'bar', title: '', labels: ['Ene'], series: [{ name: 'a', data: [1] }] })).toBe(false);

  const { container } = render(<MessageMarkdown text={'```chart\n' + source + '\n```'} />);

  expect(await screen.findByRole('region', { name: 'Metrado por actividad' })).toBeInTheDocument();

  await waitFor(() => expect(container.querySelector('.pele-xychart')).not.toBeNull());

  expect(container.querySelectorAll('.pele-series.pele-bars rect')).toHaveLength(2);
});

it('copia un gráfico como imagen PNG y oculta la opción en la vista de código', async () => {
  const write = stubClipboard();
  try {
    const { toBlob } = await import('html-to-image');
    const { container } = render(<MessageMarkdown text={chart} />);
    await screen.findByRole('region', { name: 'Ventas' });
    await waitFor(() => expect(container.querySelector('.pele-xychart')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Copiar imagen' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

    expect(toBlob).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({ pixelRatio: 2 }));

    const options = vi.mocked(toBlob).mock.calls[0][1] as { filter?: (element: Node) => boolean };
    const zoom = document.createElement('div');
    zoom.classList.add('pele-zoom');

    expect(options.filter?.(zoom)).toBe(false);
    expect(options.filter?.(document.createElement('svg'))).toBe(true);
    expect(Object.keys(write.mock.calls[0][0][0].items)).toEqual(['image/png']);
    expect(await screen.findByRole('button', { name: 'Imagen copiada' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Código' }));

    expect(screen.queryByRole('button', { name: /imagen/i })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
