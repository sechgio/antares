import { fireEvent, render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createLayer } from '../constants';
import { LayerRow } from '../editor/LayerRow';

const noops = {
  onToggleExpanded: () => {},
  onSelect: () => {},
  onStartRename: () => {},
  onRenameDraftChange: () => {},
  onCommitRename: () => {},
  onCancelRename: () => {},
  onToggleVisible: () => {},
  onToggleLocked: () => {},
  onMoveLayer: () => {},
  onDropHover: () => {},
};

function layerRow(depth: number) {
  return (
    <ul>
      <LayerRow
        layer={createLayer('rect')}
        depth={depth}
        hasChildren={false}
        expanded={false}
        selected={false}
        renaming={false}
        renameDraft=""
        dropPosition={null}
        layerRenameRef={{ current: null }}
        {...noops}
      />
    </ul>
  );
}

describe('LayerRow', () => {
  it('acota la sangría de una capa profunda al ancho del panel', () => {
    expect(renderToStaticMarkup(layerRow(4999))).toContain('padding-left:min(79992px, 30%)');
  });

  it('retira el fantasma si la fila se desmonta a mitad de arrastre', () => {
    const dataTransfer = {
      setData: vi.fn(),
      getData: vi.fn(() => ''),
      setDragImage: vi.fn(),
      effectAllowed: 'move',
      dropEffect: 'move',
    };
    const { container, unmount } = render(layerRow(0));
    const row = container.querySelector<HTMLElement>('.canvas-list-row')!;

    fireEvent.dragStart(row, { dataTransfer });
    expect(document.body.querySelector('.canvas-layer-drag-ghost')).not.toBeNull();

    unmount();
    expect(document.body.querySelector('.canvas-layer-drag-ghost')).toBeNull();
  });
});
