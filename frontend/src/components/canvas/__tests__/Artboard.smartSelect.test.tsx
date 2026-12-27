import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLayer } from '../constants';
import Artboard from '../editor/Artboard';
import { createEmptyDocument, parseMm, type CanvasLayer } from '../types';

function rectAt(id: string, xMm: number, yMm: number, w = 10, h = 10): CanvasLayer {
  return createLayer('rect', {
    id,
    cssVars: {
      ...createLayer('rect').cssVars,
      '--translate-x': `${xMm}mm`,
      '--translate-y': `${yMm}mm`,
      '--width': `${w}mm`,
      '--height': `${h}mm`,
    },
  });
}

describe('Artboard smart-selection handles', () => {
  let frames: Map<number, FrameRequestCallback>;
  let nextId: number;

  beforeEach(() => {
    frames = new Map();
    nextId = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const tick = (now = 16.7) => {
    const queued = [...frames.values()];
    frames.clear();
    queued.forEach((cb) => cb(now));
  };

  const setup = (layers: CanvasLayer[], selectedIds: string[]) => {
    const base = createEmptyDocument('Test');
    const onChangeLayers = vi.fn();
    const artboard = (next: CanvasLayer[], ids: string[]) => (
      <Artboard
        document={{ ...base, layers: [...base.layers, ...next] }}
        selectedIds={ids}
        zoom={1}
        tool="select"
        pan={{ x: 0, y: 0 }}
        onPan={() => {}}
        onSelect={() => {}}
        onSelectIds={() => {}}
        onChangeLayers={onChangeLayers}
      />
    );
    const { rerender } = render(artboard(layers, selectedIds));
    return { onChangeLayers, show: (next: CanvasLayer[], ids: string[]) => rerender(artboard(next, ids)) };
  };

  it('muestra la separación en el eje correcto y ofrece uniformarla solo cuando hace falta', () => {
    const selection = ['right', 'left', 'middle'];
    const row = [rectAt('right', 40, 10), rectAt('left', 10, 12), rectAt('middle', 25, 11)];
    const { show } = setup(row, selection);
    const gaps = () => screen.queryAllByLabelText(/^Separación \d+$/);
    const tidy = () => screen.queryByLabelText('Espaciado uniforme');

    expect(gaps().map((handle) => handle.title)).toEqual(['5.0 mm', '5.0 mm']);
    expect(gaps()[0]).toHaveStyle({ cursor: 'ew-resize' });
    expect(tidy()).not.toBeInTheDocument();

    show([rectAt('right', 60, 10), row[1], row[2]], selection);
    expect(gaps().map((handle) => handle.title)).toEqual(['5.0 mm', '25.0 mm']);
    expect(tidy()).toBeInTheDocument();

    const column = [rectAt('right', 11, 50), rectAt('left', 10, 10), rectAt('middle', 12, 30)];
    show(column, selection);
    expect(gaps().map((handle) => handle.title)).toEqual(['10.0 mm', '10.0 mm']);
    expect(gaps()[0]).toHaveStyle({ cursor: 'ns-resize' });
    expect(tidy()).not.toBeInTheDocument();

    show([rectAt('right', 70, 80), row[1], rectAt('middle', 40, 40)], selection);
    expect(gaps()).toHaveLength(0);
    expect(tidy()).not.toBeInTheDocument();
    show(row, ['left']);
    expect(gaps()).toHaveLength(0);
  });

  it('mueve solo las capas siguientes y sus descendientes, con un solo cambio al soltar', () => {
    const a = rectAt('a', 10, 10);
    const b = createLayer('group', { id: 'b', cssVars: rectAt('box', 30, 10).cssVars });
    const child = { ...rectAt('child', 32, 12, 4, 4), parentId: b.id };
    const c = rectAt('c', 50, 10);
    const { onChangeLayers } = setup([c, a, child, b], ['c', 'a', 'b']);
    const handle = screen.getByTestId('canvas-gap-handle-0');
    const mm = 96 / 25.4;

    fireEvent.pointerDown(handle, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 100 + 5 * mm, clientY: 100 });
    act(() => tick());
    expect(onChangeLayers).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { clientX: 100 + 5 * mm, clientY: 100 });

    expect(onChangeLayers).toHaveBeenCalledTimes(1);
    const committed = onChangeLayers.mock.calls[0][0] as CanvasLayer[];
    const x = (l: CanvasLayer) => parseMm(l.cssVars['--translate-x']);
    expect(x(committed.find((l) => l.id === 'a')!)).toBe(10);
    expect(x(committed.find((l) => l.id === 'b')!)).toBe(35);
    expect(x(committed.find((l) => l.id === 'c')!)).toBe(55);
    expect(x(committed.find((l) => l.id === 'child')!)).toBe(37);
  });

  it('clicking the tidy handle equalizes gaps in one commit', () => {
    const a = rectAt('a', 10, 10);
    const b = rectAt('b', 25, 10);
    const c = rectAt('c', 60, 10);
    const { onChangeLayers } = setup([a, b, c], ['a', 'b', 'c']);

    fireEvent.pointerDown(screen.getByTestId('canvas-tidy-handle'), { button: 0 });
    fireEvent.pointerUp(window, { button: 0 });

    expect(onChangeLayers).toHaveBeenCalledTimes(1);
    const committed = onChangeLayers.mock.calls[0][0] as CanvasLayer[];
    const x = (l: CanvasLayer) => parseMm(l.cssVars['--translate-x']);
    expect(x(committed.find((l) => l.id === 'a')!)).toBe(10);
    expect(x(committed.find((l) => l.id === 'b')!)).toBe(35);
    expect(x(committed.find((l) => l.id === 'c')!)).toBe(60);
  });
});
