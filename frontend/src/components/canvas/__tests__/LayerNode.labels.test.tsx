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
