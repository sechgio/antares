import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCanvasClipboard } from '../hooks/useCanvasClipboard';
import { createLayer } from '../constants';
import type { CanvasLayer } from '../types';
import { boxCss } from './fixtures';

type Params = Parameters<typeof useCanvasClipboard>[0];

function setup(layers: CanvasLayer[], overrides: Partial<Params> = {}) {
  const input: Params = {
    documentLayers: layers,
    pageIndex: 0,
    selectedIds: [],
    clipboard: [],
    setClipboard: vi.fn(),
    sealPanelAndAbortGesture: vi.fn(),
    setAllLayers: vi.fn(),
    setSelectedIds: vi.fn(),
    ...overrides,
  };
  const { result } = renderHook(() => useCanvasClipboard(input));
  return { input, ...result.current };
}

afterEach(() => vi.unstubAllGlobals());

describe('useCanvasClipboard cutLayersToClipboard', () => {
  it('copia con descendientes, sella el gesto, elimina y devuelve las raíces cortadas', () => {
    const group = createLayer('group');
    const child: CanvasLayer = { ...createLayer('rect'), parentId: group.id };
    const other = createLayer('ellipse');
    const { input, cutLayersToClipboard: cut } = setup([group, child, other]);

    expect(cut([group.id])).toEqual([group.id]);

    const copied = vi.mocked(input.setClipboard).mock.calls[0][0] as CanvasLayer[];
    expect(copied.map((l) => l.id).sort()).toEqual([child.id, group.id].sort());
    expect(input.sealPanelAndAbortGesture).toHaveBeenCalledTimes(1);
    const remaining = vi.mocked(input.setAllLayers).mock.calls[0][0] as CanvasLayer[];
    expect(remaining.map((l) => l.id)).toEqual([other.id]);
  });

  it('omite bloqueadas y frames y no muta nada si no queda nada editable', () => {
    const locked = createLayer('rect', { locked: true });
    const frame: CanvasLayer = { ...createLayer('rect'), type: 'frame' };
    const { input, cutLayersToClipboard: cut } = setup([locked, frame]);

    expect(cut([locked.id, frame.id])).toEqual([]);

    expect(input.setClipboard).not.toHaveBeenCalled();
    expect(input.sealPanelAndAbortGesture).not.toHaveBeenCalled();
    expect(input.setAllLayers).not.toHaveBeenCalled();
  });
});

describe('useCanvasClipboard pasteClipboard', () => {
  it('copiar y pegar en el propio documento conserva la capa copiada con una sola copia', async () => {
    const original = createLayer('rect');
    const other = createLayer('ellipse');
    const { input, pasteClipboard: paste } = setup([original, other], {
      selectedIds: [original.id],
      clipboard: [original],
    });

    await act(async () => {
      await paste();
    });

    const layers = vi.mocked(input.setAllLayers).mock.calls[0][0] as CanvasLayer[];
    const selectedIds = vi.mocked(input.setSelectedIds).mock.calls[0][0] as string[];

    expect(layers.filter((l) => l.id === original.id)).toHaveLength(1);
    expect(layers).toHaveLength(3);
    expect(new Set(layers.map((l) => l.id)).size).toBe(layers.length);
    expect(selectedIds).toHaveLength(1);
    expect(selectedIds[0]).not.toBe(original.id);
  });

  it('cortar y pegar sigue dando una única copia de la capa cortada', async () => {
    const source = createLayer('rect');
    const other = createLayer('ellipse');
    const { input, pasteClipboard: paste } = setup([other], { clipboard: [source] });

    await act(async () => {
      await paste();
    });

    const layers = vi.mocked(input.setAllLayers).mock.calls[0][0] as CanvasLayer[];

    expect(layers.some((l) => l.id === source.id)).toBe(false);
    expect(layers).toHaveLength(2);
    expect(new Set(layers.map((l) => l.id)).size).toBe(layers.length);
  });
});

describe('useCanvasClipboard system clipboard', () => {
  it('reemplaza la selección con un grupo del portapapeles del sistema y reubica sus hijos', async () => {
    const target = createLayer('rect', { pageIndex: 1, cssVars: boxCss('50mm', '60mm', '20mm', '10mm') });
    const group = createLayer('group', { id: 'group', cssVars: boxCss('0mm', '0mm', '40mm', '40mm') });
    const child = createLayer('star', { id: 'child', parentId: group.id, cssVars: boxCss('5mm', '5mm', '20mm', '10mm') });
    const readText = vi.fn().mockResolvedValue(JSON.stringify([group, child]));
    vi.stubGlobal('navigator', { clipboard: { readText } });
    const { input, pasteReplaceClipboard } = setup([target], { pageIndex: 1, selectedIds: [target.id] });

    await act(() => pasteReplaceClipboard());

    expect(readText).toHaveBeenCalledTimes(1);
    expect(input.sealPanelAndAbortGesture).toHaveBeenCalledTimes(1);
    const layers = vi.mocked(input.setAllLayers).mock.calls[0][0];
    expect(layers).toHaveLength(2);
    const [newGroup, newChild] = layers;
    expect(newGroup).toMatchObject({
      type: 'group', pageIndex: 1, cssVars: { '--translate-x': '50mm', '--translate-y': '60mm' },
    });
    expect(newChild).toMatchObject({
      type: 'star', pageIndex: 1, parentId: newGroup.id,
      cssVars: { '--translate-x': '55mm', '--translate-y': '65mm' },
    });
    expect(new Set([target.id, group.id, child.id, newGroup.id, newChild.id]).size).toBe(5);
    expect(input.setSelectedIds).toHaveBeenCalledExactlyOnceWith([newGroup.id]);
  });

  it('ignora texto inválido tanto al pegar como al reemplazar capas', async () => {
    const target = createLayer('rect');
    const readText = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { readText } });
    const { input, pasteClipboard, pasteReplaceClipboard } = setup([target], { selectedIds: [target.id] });
    const invalidText = [
      '', 'not-json', '{}', '[]', '[null]',
      '[{"id":"x","cssVars":{}}]',
      '[{"type":"rect"}]',
      '[{"type":"rect","cssVars":null}]',
      '[{"type":"rect","cssVars":[]}]',
    ];

    for (const text of invalidText) {
      readText.mockResolvedValue(text);
      await act(() => pasteClipboard());
      await act(() => pasteReplaceClipboard());
      expect(input.setClipboard, text).not.toHaveBeenCalled();
      expect(input.setAllLayers, text).not.toHaveBeenCalled();
      expect(input.setSelectedIds, text).not.toHaveBeenCalled();
      expect(input.sealPanelAndAbortGesture, text).not.toHaveBeenCalled();
    }
  });
});
