import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createLayer } from '../constants';
import { useCanvasHistory } from '../hooks/useCanvasHistory';
import { useGestureBaselines } from '../hooks/useGestureBaselines';
import { createComponentFromLayer, instantiateComponent } from '../ops/components';
import { createGuide, moveGuide } from '../ops/guides';
import { createEmptyDocument } from '../types';

describe('useGestureBaselines', () => {
  it('captures baseline without changing document when layers are referentially unchanged', () => {
    const base = createEmptyDocument('Test');
    base.layers.push(createLayer('rect', { pageIndex: 0 }));

    const { result } = renderHook(() => {
      const history = useCanvasHistory(base);
      const gesture = useGestureBaselines({ history, pageIndex: 0 });
      return { history, gesture };
    });

    const docBefore = result.current.history.document;
    act(() => {
      result.current.gesture.setPageLayersLive(docBefore.layers);
    });

    expect(result.current.history.document).toBe(docBefore);
    expect(result.current.gesture.gestureBaselineRef.current).not.toBeNull();
  });

  it('pushes live layers via updateSilent after geometry changes', () => {
    const base = createEmptyDocument('Test');
    const layer = createLayer('rect', { pageIndex: 0 });
    base.layers.push(layer);

    const { result } = renderHook(() => {
      const history = useCanvasHistory(base);
      const gesture = useGestureBaselines({ history, pageIndex: 0 });
      return { history, gesture };
    });

    const moved = [
      {
        ...layer,
        cssVars: { ...layer.cssVars, '--translate-x': '40mm' },
      },
    ];
    act(() => {
      result.current.gesture.setPageLayersLive(moved);
    });

    expect(result.current.history.document.layers[0]?.cssVars['--translate-x']).toBe('40mm');
  });

  it.each([false, true])('inherits the final master size when the instance also moves: %s', (moveInstance) => {
    const base = createEmptyDocument('Test');
    const master = createComponentFromLayer(createLayer('rect', { pageIndex: 0 }), base);
    const { instance } = instantiateComponent(master, base, { '--translate-x': '20mm' });
    base.layers = [master, instance];
    const masterWidth = master.cssVars['--width'];

    const { result } = renderHook(() => {
      const history = useCanvasHistory(base);
      const gesture = useGestureBaselines({ history, pageIndex: 0 });
      return { history, gesture };
    });

    const resized = { ...master, cssVars: { ...master.cssVars, '--width': '85mm' } };
    const moved = moveInstance
      ? { ...instance, cssVars: { ...instance.cssVars, '--translate-x': '40mm' } }
      : instance;
    act(() => {
      const { gesture } = result.current;
      gesture.setPageLayersLive(base.layers);
      gesture.setPageLayersLive([resized, moved]);
      gesture.commitPageLayersGesture();
    });

    const committed = result.current.history.document.layers[1];
    expect(committed?.cssVars['--width']).toBe('85mm');
    expect(committed?.meta?.overrideVars?.['--width']).toBeUndefined();
    expect(committed?.cssVars['--translate-x']).toBe(moveInstance ? '40mm' : '20mm');
    expect(committed?.meta?.overrideVars?.['--translate-x']).toBe(moveInstance ? '40mm' : '20mm');
    expect(result.current.history.past).toHaveLength(1);

    act(() => result.current.history.undo());
    expect(result.current.history.document.layers[1]?.cssVars['--width']).toBe(masterWidth);
    expect(result.current.history.document.layers[1]?.cssVars['--translate-x']).toBe('20mm');
    act(() => result.current.history.redo());
    expect(result.current.history.document.layers[1]).toEqual(committed);
  });

  it('onDocumentChangeLive coalesces repeated guide nudges into one undo entry', () => {
    const base = createEmptyDocument('Test');
    const guide = createGuide('x', 10, 0);
    base.guides = [guide];

    const { result } = renderHook(() => {
      const history = useCanvasHistory(base);
      const gesture = useGestureBaselines({ history, pageIndex: 0 });
      return { history, gesture };
    });

    act(() => {
      result.current.gesture.onDocumentChangeLive(moveGuide(result.current.history.document, guide.id, 11));
    });
    act(() => {
      result.current.gesture.onDocumentChangeLive(moveGuide(result.current.history.document, guide.id, 12));
    });
    expect(result.current.history.document.guides?.[0]?.posMm).toBe(12);
    expect(result.current.history.canUndo).toBe(false);

    act(() => {
      result.current.gesture.onPanelCommitLive();
    });
    expect(result.current.history.canUndo).toBe(true);

    act(() => {
      result.current.history.undo();
    });
    expect(result.current.history.document.guides?.[0]?.posMm).toBe(10);
    expect(result.current.history.canUndo).toBe(false);
  });

  it('onPanelChangeLayersLive keeps one undo entry until commit', () => {
    const base = createEmptyDocument('Test');
    const layer = createLayer('rect', { pageIndex: 0, id: 'r1' });
    layer.cssVars['--translate-x'] = '10mm';
    base.layers.push(layer);

    const { result } = renderHook(() => {
      const history = useCanvasHistory(base);
      const gesture = useGestureBaselines({ history, pageIndex: 0 });
      return { history, gesture };
    });

    const moved = [
      {
        ...layer,
        cssVars: { ...layer.cssVars, '--translate-x': '18mm' },
      },
    ];
    act(() => {
      result.current.gesture.onPanelChangeLayersLive(moved);
    });
    expect(result.current.history.document.layers[0]?.cssVars['--translate-x']).toBe('18mm');
    expect(result.current.history.canUndo).toBe(false);

    act(() => {
      result.current.gesture.onPanelCommitLive();
    });
    expect(result.current.history.canUndo).toBe(true);
  });
});
