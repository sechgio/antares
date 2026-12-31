import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createLayer } from '../constants';
import LayerNode from '../editor/LayerNode';

it.each([
  ['imageSlot', { index: 2 }, 'Foto 3'],
  ['logo', { side: 'right' }, 'Logo R'],
  ['grid', { cols: 3, rows: 4 }, 'Grid 3×4'],
  ['rect', {}, ''],
  ['ellipse', {}, ''],
  ['star', {}, ''],
  ['group', {}, 'Grupo'],
  ['checkbox', { checked: true }, '✓'],
  ['checkbox', { checked: false }, ''],
  ['signature', {}, 'Texto de prueba'],
  ['text', {}, 'Texto de prueba'],
] as const)('conserva la etiqueta visible para %s', (kind, meta, expected) => {
  const layer = createLayer(kind, { meta, value: 'Texto de prueba', name: 'Capa' });
  const { container } = render(
    <LayerNode
      layer={layer}
      selected={false}
      interactive
      scale={1}
      editing={false}
      onSelect={vi.fn()}
      onLayerPointerDown={vi.fn()}
    />,
  );
  expect(container.textContent).toBe(expected);
});

it('actualiza las celdas y conserva el borde y la escala al cambiar los datos de una tabla', () => {
  const layer = createLayer('table', {
    cssVars: { '--border-color': '#abcdef' },
    meta: {
      rowsData: JSON.stringify({
        cells: [
          ['A', 'B'],
          ['C', 'D'],
        ],
      }),
    },
  });
  const props = { selected: false, interactive: true, scale: 2, onSelect: vi.fn(), onLayerPointerDown: vi.fn() };
  const view = render(<LayerNode layer={layer} {...props} />);
  expect(view.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['A', 'B', 'C', 'D']);
  expect(view.getByText('A')).toHaveStyle({ padding: '2px 4px', border: '1px solid #abcdef' });
  view.rerender(<LayerNode layer={{ ...layer, meta: {} }} {...props} />);
  expect(view.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['', '']);
});
