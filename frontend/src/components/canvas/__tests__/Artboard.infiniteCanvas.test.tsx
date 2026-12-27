import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createLayer } from '../constants';
import Artboard from '../editor/Artboard';
import { mmToScreenPx } from '../ops/drawHelpers';
import { createEmptyDocument, type CanvasTool } from '../types';

function renderArtboard(tool: CanvasTool, extra: Partial<Parameters<typeof Artboard>[0]> = {}) {
  const document = createEmptyDocument('Test');
  return render(
    <Artboard
      document={document}
      selectedIds={[]}
      zoom={1}
      tool={tool}
      pan={{ x: 0, y: 0 }}
      onPan={() => {}}
      onSelect={() => {}}
      onSelectIds={() => {}}
      onChangeLayers={() => {}}
      {...extra}
    />,
  );
}

describe('Artboard infinite canvas', () => {
  it('draws a layer that starts outside the page', () => {
    const onDrawLayer = vi.fn();
    renderArtboard('rect', { onDrawLayer });
    const viewport = screen.getByTestId('canvas-viewport');

    fireEvent.pointerDown(viewport, {
      pointerId: 1,
      button: 0,
      clientX: -mmToScreenPx(30, 1),
      clientY: -mmToScreenPx(20, 1),
    });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: -mmToScreenPx(10, 1), clientY: -mmToScreenPx(5, 1) });

    expect(onDrawLayer).toHaveBeenCalledTimes(1);
    const [tool, rect] = onDrawLayer.mock.calls[0]!;
    expect(tool).toBe('rect');
    expect(rect.x).toBeCloseTo(-30, 0);
    expect(rect.y).toBeCloseTo(-20, 0);
    expect(rect.w).toBeCloseTo(20, 0);
    expect(rect.h).toBeCloseTo(15, 0);
  });

  it('selects off-page layers with a marquee started outside the page', () => {
    const offPage = createLayer('rect', {
      id: 'off',
      cssVars: { '--translate-x': '-40mm', '--translate-y': '-40mm', '--width': '10mm', '--height': '10mm' },
    });
    const document = createEmptyDocument('Test');
    document.layers.push(offPage);
    const onSelectIds = vi.fn();
    render(
      <Artboard
        document={document}
        selectedIds={[]}
        zoom={1}
        tool="select"
        pan={{ x: 0, y: 0 }}
        onPan={() => {}}
        onSelect={() => {}}
        onSelectIds={onSelectIds}
        onChangeLayers={() => {}}
      />,
    );
    const viewport = screen.getByTestId('canvas-viewport');

    fireEvent.pointerDown(viewport, {
      pointerId: 1,
      button: 0,
      clientX: -mmToScreenPx(50, 1),
      clientY: -mmToScreenPx(50, 1),
    });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: -mmToScreenPx(20, 1), clientY: -mmToScreenPx(20, 1) });

    expect(onSelectIds).toHaveBeenLastCalledWith(['off']);
  });

  it('ignores off-page clicks that land on viewport chrome', () => {
    const onDrawLayer = vi.fn();
    const { container } = renderArtboard('rect', { onDrawLayer });
    const panLayer = container.querySelector<HTMLElement>('[data-testid="canvas-pan-layer"]')!;

    fireEvent.pointerDown(panLayer, { pointerId: 1, button: 0, clientX: -50, clientY: -50 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: -10, clientY: -10 });

    expect(onDrawLayer).not.toHaveBeenCalled();
  });

  it('does not pick a color when the eyedropper clicks outside the page', () => {
    const onEyedropperPick = vi.fn();
    renderArtboard('select', { eyedropperActive: true, onEyedropperPick });

    fireEvent.pointerDown(screen.getByTestId('canvas-viewport'), {
      pointerId: 1,
      button: 0,
      clientX: -50,
      clientY: -50,
    });

    expect(onEyedropperPick).not.toHaveBeenCalled();
  });

  it('applies wheel pan to the live camera once per frame and respects Shift', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    try {
      const setLive = vi.fn();
      const onPan = vi.fn();
      const camera = {
        subscribe: () => () => {},
        getZoom: () => 1.2,
        getPan: () => ({ x: 10, y: 20 }),
        setLive,
      };
      renderArtboard('select', { camera, onPan });

      const viewport = screen.getByTestId('canvas-viewport');
      const tick = () => act(() => frames.splice(0).forEach((cb) => cb(16)));
      fireEvent.wheel(viewport, { deltaX: 0, deltaY: 6 });
      fireEvent.wheel(viewport, { deltaX: 4, deltaY: 2 });
      expect(setLive).not.toHaveBeenCalled();
      tick();
      expect(setLive).toHaveBeenCalledExactlyOnceWith(1.2, { x: 6, y: 12 });

      fireEvent.wheel(viewport, { deltaX: 0, deltaY: 40, shiftKey: true });
      tick();
      fireEvent.wheel(viewport, { deltaX: 3, deltaY: 10, shiftKey: true });
      tick();
      expect(setLive.mock.calls).toEqual([
        [1.2, { x: 6, y: 12 }],
        [1.2, { x: -30, y: 20 }],
        [1.2, { x: 7, y: 10 }],
      ]);
      expect(onPan).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('anchors Ctrl+wheel zoom at the pointer and stops at the minimum zoom', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    try {
      const onZoom = vi.fn();
      const onPan = vi.fn();
      const tick = () => act(() => frames.splice(0).forEach((cb) => cb(16)));
      const { unmount } = renderArtboard('select', { onZoom, onPan, pan: { x: 8, y: 4 } });
      fireEvent.wheel(screen.getByTestId('canvas-viewport'), {
        ctrlKey: true, clientX: 40, clientY: 10, deltaY: -100,
      });
      tick();
      expect(onZoom).toHaveBeenCalledExactlyOnceWith(1.25);
      expect(onPan).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 2.5 });

      fireEvent.wheel(screen.getByTestId('canvas-viewport'), {
        ctrlKey: true, clientX: 40, clientY: 10, deltaY: 80,
      });
      tick();
      expect(onZoom).toHaveBeenLastCalledWith(0.819);
      expect(onPan).toHaveBeenLastCalledWith({ x: expect.closeTo(13.792), y: expect.closeTo(5.086) });
      unmount();

      onZoom.mockClear();
      onPan.mockClear();
      renderArtboard('select', { onZoom, onPan, zoom: 0.02 });
      fireEvent.wheel(screen.getByTestId('canvas-viewport'), {
        ctrlKey: true, clientX: 40, clientY: 10, deltaY: 8000,
      });
      tick();
      expect(onZoom).not.toHaveBeenCalled();
      expect(onPan).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('pans without switching the artboard out of native zoom', () => {
    let notify!: (zoom: number, pan: { x: number; y: number }) => void;
    const camera = {
      subscribe: (listener: typeof notify) => {
        notify = listener;
        return () => {};
      },
      getZoom: () => 2,
      getPan: () => ({ x: 0, y: 0 }),
    };
    const { container } = renderArtboard('select', { zoom: 2, camera });
    const artboard = container.querySelector<HTMLElement>('[data-testid="canvas-artboard"]')!;
    const panLayer = container.querySelector<HTMLElement>('[data-testid="canvas-pan-layer"]')!;

    act(() => notify(2, { x: 120, y: -40 }));

    expect(panLayer.style.transform).toBe('translate3d(calc(-50% + 120px), calc(-50% + -40px), 0)');
    expect(artboard.style.zoom).toBe('2');
    expect(artboard.style.transform).toBe('translate(-50%, -50%)');
    expect(artboard.style.willChange).toBe('');
  });
});
