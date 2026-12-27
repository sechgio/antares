import { describe, expect, it, vi } from 'vitest';
import {
  createCanvasContextActionHandler,
  type CanvasContextActionsInput,
} from '../hooks/canvasContextActions';
import type { CanvasContextMenuState } from '../editor/ContextMenu';
import { createLayer } from '../constants';
import { createEmptyDocument, type CanvasDocument, type CanvasLayer } from '../types';
import { boxCss } from './fixtures';

function makeDoc(layers: CanvasLayer[]): CanvasDocument {
  const doc = createEmptyDocument('test');
  return { ...doc, layers: [...doc.layers, ...layers] };
}

function menu(layerId: string | null): CanvasContextMenuState {
  return {
    x: 0,
    y: 0,
    layerId,
    locked: false,
    visible: true,
    isContainer: false,
    canGroup: false,
    canUngroup: false,
    canPaste: true,
  };
}

function makeInput(doc: CanvasDocument, overrides: Partial<CanvasContextActionsInput> = {}) {
  const input: CanvasContextActionsInput = {
    contextMenu: null,
    selectedIds: [],
    pageLayers: doc.layers.filter((l) => (l.pageIndex ?? 0) === 0),
    document: doc,
    setDocument: vi.fn(),
    pasteClipboard: vi.fn(),
    pasteReplaceClipboard: vi.fn(),
    copyLayersToClipboard: vi.fn(),
    cutLayersToClipboard: vi.fn(() => [] as string[]),
    sealPanelAndAbortGesture: vi.fn(),
    startContainerOrInlineEdit: vi.fn(),
    setSelectedIds: vi.fn(),
    setEyedropperActive: vi.fn(),
    setAllLayers: vi.fn(),
    propsClipboardRef: { current: null },
    ...overrides,
  };
  return input;
}

describe('createCanvasContextActionHandler', () => {
  it('paste y pasteInPlace llaman pasteClipboard con y sin offset', () => {
    const input = makeInput(makeDoc([]));
    const run = createCanvasContextActionHandler(input);
    run('paste');
    run('pasteInPlace');
    expect(vi.mocked(input.pasteClipboard).mock.calls.map((c) => c[0])).toEqual([
      undefined,
      0,
    ]);
  });

  it('selectUnderCursor selecciona la capa del arg y no selecciona ids inexistentes', () => {
    const a = createLayer('rect');
    const doc = makeDoc([a]);
    const input = makeInput(doc);
    const run = createCanvasContextActionHandler(input);
    run('selectUnderCursor', a.id);
    expect(input.setSelectedIds).toHaveBeenCalledWith([a.id]);
    run('selectUnderCursor', 'no-existe');
    expect(input.setSelectedIds).toHaveBeenCalledTimes(1);
  });

  it('eyedropper selecciona la capa si no estaba seleccionada y activa el modo', () => {
    const a = createLayer('rect');
    const input = makeInput(makeDoc([a]), { contextMenu: menu(a.id), selectedIds: [] });
    createCanvasContextActionHandler(input)('eyedropper');
    expect(input.setSelectedIds).toHaveBeenCalledWith([a.id]);
    expect(input.setEyedropperActive).toHaveBeenCalledWith(true);
  });

  it('sin layerId las acciones de capa no hacen nada', () => {
    const input = makeInput(makeDoc([]), { contextMenu: menu(null) });
    const run = createCanvasContextActionHandler(input);
    for (const action of ['edit', 'copy', 'duplicate', 'delete', 'toggleLock'] as const) {
      run(action);
    }
    expect(input.setAllLayers).not.toHaveBeenCalled();
    expect(input.copyLayersToClipboard).not.toHaveBeenCalled();
    expect(input.startContainerOrInlineEdit).not.toHaveBeenCalled();
  });

  it('copy incluye descendientes de la selección', () => {
    const group = createLayer('group');
    const child = { ...createLayer('rect'), parentId: group.id };
    const doc = makeDoc([group, child]);
    const input = makeInput(doc, { contextMenu: menu(group.id) });
    createCanvasContextActionHandler(input)('copy');
    const copied = vi.mocked(input.copyLayersToClipboard).mock.calls[0][0] as CanvasLayer[];
    expect(copied.map((l) => l.id).sort()).toEqual([child.id, group.id].sort());
  });

  it('pega la apariencia del menú en la selección editable y conserva su geometría', () => {
    const appearance = {
      '--background-color': '#3366FF', '--border-color': '#FF0000', '--opacity': '80',
    } as const;
    const source = createLayer('rect', {
      cssVars: boxCss('10mm', '20mm', '40mm', '12mm', { '--rotate': '15', ...appearance }),
    });
    const target = createLayer('ellipse', {
      cssVars: boxCss('30mm', '50mm', '18mm', '25mm', { '--rotate': '30' }),
    });
    const other = createLayer('rect');
    const locked = createLayer('rect', { locked: true });
    const doc = makeDoc([source, target, other, locked]);
    const [frame] = doc.layers;
    const copy = makeInput(doc, { contextMenu: menu(source.id) });
    createCanvasContextActionHandler(copy)('copyProps');

    const paste = makeInput(doc, {
      contextMenu: menu(target.id),
      selectedIds: [target.id, other.id, locked.id, frame.id],
      propsClipboardRef: copy.propsClipboardRef,
    });
    createCanvasContextActionHandler(paste)('pasteProps');
    expect(paste.sealPanelAndAbortGesture).toHaveBeenCalledTimes(1);
    expect(paste.setAllLayers).toHaveBeenCalledExactlyOnceWith([
      frame, source,
      { ...target, cssVars: { ...target.cssVars, ...appearance } },
      { ...other, cssVars: { ...other.cssVars, ...appearance } },
      locked,
    ]);
  });

  it('pasteProps sin props copiadas no toca capas', () => {
    const a = createLayer('rect');
    const input = makeInput(makeDoc([a]), { contextMenu: menu(a.id) });
    createCanvasContextActionHandler(input)('pasteProps');
    expect(input.setAllLayers).not.toHaveBeenCalled();
  });

  it('toggleLock invierte el lock aunque la capa esté bloqueada', () => {
    const a = createLayer('rect', { locked: true });
    const input = makeInput(makeDoc([a]), { contextMenu: menu(a.id) });
    createCanvasContextActionHandler(input)('toggleLock');
    const layers = vi.mocked(input.setAllLayers).mock.calls[0][0] as CanvasLayer[];
    expect(layers.find((l) => l.id === a.id)!.locked).toBe(false);
  });

  it('toggleVisible invierte visible', () => {
    const a = createLayer('rect', { visible: false });
    const input = makeInput(makeDoc([a]), { contextMenu: menu(a.id) });
    createCanvasContextActionHandler(input)('toggleVisible');
    const layers = vi.mocked(input.setAllLayers).mock.calls[0][0] as CanvasLayer[];
    expect(layers.find((l) => l.id === a.id)!.visible).toBe(true);
  });

  it('capa bloqueada bloquea acciones destructivas pero no toggleLock', () => {
    const a = createLayer('rect', { locked: true });
    const input = makeInput(makeDoc([a]), { contextMenu: menu(a.id) });
    const run = createCanvasContextActionHandler(input);
    for (const action of ['duplicate', 'delete', 'bringFront'] as const) {
      run(action);
    }
    expect(input.setAllLayers).not.toHaveBeenCalled();
    run('toggleLock');
    expect(input.setAllLayers).toHaveBeenCalledTimes(1);
  });

  it('selectParent selecciona el padre y selectChildren los hijos', () => {
    const group = createLayer('group');
    const child = { ...createLayer('rect'), parentId: group.id };
    const doc = makeDoc([group, child]);
    const input = makeInput(doc, { contextMenu: menu(child.id) });
    createCanvasContextActionHandler(input)('selectParent');
    expect(input.setSelectedIds).toHaveBeenCalledWith([group.id]);

    const input2 = makeInput(doc, { contextMenu: menu(group.id) });
    createCanvasContextActionHandler(input2)('selectChildren');
    expect(input2.setSelectedIds).toHaveBeenCalledWith([child.id]);
  });

  it('group agrupa la selección completa cuando el contexto está seleccionado', () => {
    const a = createLayer('rect');
    const b = createLayer('ellipse');
    const doc = makeDoc([a, b]);
    const input = makeInput(doc, {
      contextMenu: menu(a.id),
      selectedIds: [a.id, b.id],
    });
    createCanvasContextActionHandler(input)('group');
    const layers = vi.mocked(input.setAllLayers).mock.calls[0][0] as CanvasLayer[];
    const group = layers.find((l) => l.type === 'group')!;
    expect(group).toBeDefined();
    expect(input.setSelectedIds).toHaveBeenCalledWith([group.id]);
  });

  it('group con contexto fuera de la selección solo usa el contexto y no agrupa', () => {
    const a = createLayer('rect');
    const b = createLayer('ellipse');
    const doc = makeDoc([a, b]);
    const input = makeInput(doc, {
      contextMenu: menu(a.id),
      selectedIds: [b.id],
    });
    createCanvasContextActionHandler(input)('group');
    expect(input.setAllLayers).not.toHaveBeenCalled();
  });

  it('ungroup solo actúa sobre grupos', () => {
    const a = createLayer('rect');
    const input = makeInput(makeDoc([a]), { contextMenu: menu(a.id) });
    createCanvasContextActionHandler(input)('ungroup');
    expect(input.setAllLayers).not.toHaveBeenCalled();
  });

  it('duplica el grupo editable con sus descendientes y selecciona solo su nueva raíz', () => {
    const group = createLayer('group');
    const nested = createLayer('group', { parentId: group.id });
    const child = createLayer('text', { parentId: nested.id });
    const locked = createLayer('rect', { locked: true });
    const doc = makeDoc([group, nested, child, locked]);
    const input = makeInput(doc, { contextMenu: menu(group.id), selectedIds: [group.id, locked.id] });
    createCanvasContextActionHandler(input)('duplicate');
    const layers = vi.mocked(input.setAllLayers).mock.calls[0][0] as CanvasLayer[];
    const originalIds = new Set(doc.layers.map(({ id }) => id));
    const copies = layers.filter(({ id }) => !originalIds.has(id));
    expect(copies).toHaveLength(3);
    expect(layers.filter(({ id }) => originalIds.has(id))).toEqual(doc.layers);
    const newGroup = copies.find((layer) => layer.type === 'group' && !layer.parentId)!;
    const newNested = copies.find((layer) => layer.type === 'group' && layer.parentId === newGroup.id)!;
    expect(copies.find((layer) => layer.type === 'text')?.parentId).toBe(newNested.id);
    expect(input.setSelectedIds).toHaveBeenCalledExactlyOnceWith([newGroup.id]);
  });

  it('delete sobre una capa seleccionada elimina toda la selección', () => {
    const a = createLayer('group');
    const child = createLayer('rect', { parentId: a.id });
    const b = createLayer('ellipse');
    const kept = createLayer('text');
    const doc = makeDoc([a, child, b, kept]);
    const input = makeInput(doc, {
      contextMenu: menu(a.id),
      selectedIds: [a.id, b.id],
    });
    createCanvasContextActionHandler(input)('delete');
    const layers = vi.mocked(input.setAllLayers).mock.calls[0][0] as CanvasLayer[];
    expect(layers).toEqual([doc.layers[0], kept]);
    const filterFn = vi.mocked(input.setSelectedIds).mock.calls[0][0] as (ids: string[]) => string[];
    expect(filterFn([a.id, b.id])).toEqual([]);
  });

  it('delete sobre una capa fuera de la selección solo la elimina a ella', () => {
    const a = createLayer('rect');
    const b = createLayer('ellipse');
    const doc = makeDoc([a, b]);
    const input = makeInput(doc, {
      contextMenu: menu(a.id),
      selectedIds: [b.id],
    });
    createCanvasContextActionHandler(input)('delete');
    const layers = vi.mocked(input.setAllLayers).mock.calls[0][0] as CanvasLayer[];
    expect(layers.find((l) => l.id === a.id)).toBeUndefined();
    expect(layers.find((l) => l.id === b.id)).toBeDefined();
    const filterFn = vi.mocked(input.setSelectedIds).mock.calls[0][0] as (ids: string[]) => string[];
    expect(filterFn([b.id])).toEqual([b.id]);
  });

  it('cut delega en cutLayersToClipboard y deselecciona solo lo eliminado', () => {
    const a = createLayer('rect');
    const b = createLayer('ellipse');
    const doc = makeDoc([a, b]);
    const cutLayersToClipboard = vi.fn(() => [a.id]);
    const input = makeInput(doc, {
      contextMenu: menu(a.id),
      selectedIds: [a.id, b.id],
      cutLayersToClipboard,
    });
    createCanvasContextActionHandler(input)('cut');
    expect(cutLayersToClipboard).toHaveBeenCalledWith([a.id, b.id]);
    const filterFn = vi.mocked(input.setSelectedIds).mock.calls[0][0] as (ids: string[]) => string[];
    expect(filterFn([a.id, b.id])).toEqual([b.id]);
  });

  it('cut sin capas eliminadas no toca la selección', () => {
    const a = createLayer('rect');
    const doc = makeDoc([a]);
    const input = makeInput(doc, {
      contextMenu: menu(a.id),
      selectedIds: [a.id],
      cutLayersToClipboard: vi.fn(() => [] as string[]),
    });
    createCanvasContextActionHandler(input)('cut');
    expect(input.setSelectedIds).not.toHaveBeenCalled();
  });

  it('pasteToReplace pasa el id cuando no está seleccionado', () => {
    const a = createLayer('rect');
    const input = makeInput(makeDoc([a]), { contextMenu: menu(a.id), selectedIds: [] });
    createCanvasContextActionHandler(input)('pasteToReplace');
    expect(input.pasteReplaceClipboard).toHaveBeenCalledWith([a.id]);
  });

  it('edit delega en startContainerOrInlineEdit', () => {
    const a = createLayer('text');
    const input = makeInput(makeDoc([a]), { contextMenu: menu(a.id) });
    createCanvasContextActionHandler(input)('edit');
    expect(input.startContainerOrInlineEdit).toHaveBeenCalledWith(a.id);
  });
});
