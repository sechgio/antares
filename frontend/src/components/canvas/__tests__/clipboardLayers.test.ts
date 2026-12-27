import { describe, expect, it } from 'vitest';
import {
  applyAppearanceVars,
  createClipboardCopyCoordinator,
  pasteToReplaceLayers,
} from '../ops/clipboardLayers';
import { createLayer } from '../constants';

describe('createClipboardCopyCoordinator', () => {
  it('keeps the newest async copy when results resolve out of order', async () => {
    const immediate: string[] = [];
    const resolved: string[] = [];
    const released: string[] = [];
    const pending: Array<(result: { layers: any[]; createdUrls: string[] }) => void> = [];
    const coordinator = createClipboardCopyCoordinator(
      (layers) => immediate.push(String(layers[0]?.id)),
      (layers) => resolved.push(String(layers[0]?.id)),
      (url) => released.push(url),
    );
    const layerA = { id: 'a' } as any;
    const layerB = { id: 'b' } as any;

    coordinator.copy([layerA], () => new Promise((resolve) => pending.push(resolve)));
    coordinator.copy([layerB], () => new Promise((resolve) => pending.push(resolve)));
    await Promise.resolve();
    await Promise.resolve();
    pending[1]!({ layers: [{ id: 'b' }], createdUrls: ['blob:b'] });
    await Promise.resolve();
    pending[0]!({ layers: [{ id: 'a' }], createdUrls: ['blob:a'] });
    await Promise.resolve();
    await Promise.resolve();

    expect(immediate).toEqual(['a', 'b']);
    expect(resolved).toEqual(['b']);
    expect(released).toEqual(['blob:a']);
  });

  it('releases active URLs when invalidated', async () => {
    const released: string[] = [];
    let resolveCopy!: (result: { layers: any[]; createdUrls: string[] }) => void;
    const coordinator = createClipboardCopyCoordinator(
      () => {},
      () => {},
      (url) => released.push(url),
    );

    const copyDone = coordinator.copy([], () => new Promise((resolve) => { resolveCopy = resolve; }));
    await Promise.resolve();
    resolveCopy({ layers: [], createdUrls: ['blob:active'] });
    await copyDone;
    coordinator.invalidate();

    expect(released).toEqual(['blob:active']);
  });
});

describe('appearance vars (copy/paste properties)', () => {
  it('applyAppearanceVars no-ops on empty ids or empty appearance', () => {
    const a = createLayer('rect', { id: 'a' });
    expect(applyAppearanceVars([a], { '--background-color': '#FFF' }, [])).toEqual([a]);
    expect(applyAppearanceVars([a], {}, ['a'])).toEqual([a]);
  });
});

describe('pasteToReplaceLayers', () => {
  const at = (id: string, x: number, y: number, extra: Record<string, string> = {}) =>
    createLayer('rect', {
      id,
      cssVars: {
        ...createLayer('rect').cssVars,
        '--translate-x': `${x}mm`,
        '--translate-y': `${y}mm`,
        '--width': '20mm',
        '--height': '10mm',
        ...extra,
      },
    });

  it('returns null with no valid targets or empty clipboard', () => {
    const locked = { ...at('t', 0, 0), locked: true };
    expect(pasteToReplaceLayers([locked], [at('c', 0, 0)], ['t'])).toBeNull();
    expect(pasteToReplaceLayers([locked], [], ['t'])).toBeNull();
    expect(pasteToReplaceLayers([locked], [at('c', 0, 0)], [])).toBeNull();
  });

  it('dedupes incoming layers that share an id', () => {
    const target = at('target', 10, 10);
    const result = pasteToReplaceLayers(
      [target],
      [at('dup', 0, 0), at('dup', 5, 5)],
      ['target'],
    )!;
    const ids = result.layers.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.layers).toHaveLength(1);
  });

  it('remaps instanceOf and componentId to regenerated ids inside the pasted set', () => {
    const target = at('target', 0, 0);
    const master = createLayer('component', {
      id: 'm',
      cssVars: at('m', 0, 0).cssVars,
    });
    master.meta = { componentId: 'm', variants: {} };
    const inst = at('i', 5, 5);
    inst.meta = { instanceOf: 'm', variant: 'a', variantProps: { k: 'v' } };

    const result = pasteToReplaceLayers([target], [master, inst], ['target'])!;
    const newMaster = result.layers.find((l) => l.type === 'component')!;
    const newInst = result.layers.find((l) => l.type === 'rect')!;
    expect(newInst.meta?.instanceOf).toBe(newMaster.id);
    expect(newInst.meta?.variant).toBe('a');
    expect(newMaster.meta?.componentId).toBe(newMaster.id);
  });

  it('strips a dangling instanceOf when the master is absent from the target doc', () => {
    const target = at('target', 0, 0);
    const inst = at('i', 5, 5);
    inst.meta = { instanceOf: 'gone-master', variant: 'a', variantProps: { k: 'v' } };

    const result = pasteToReplaceLayers([target], [inst], ['target'])!;
    const pasted = result.layers[0]!;
    expect(pasted.meta?.instanceOf).toBeUndefined();
    expect(pasted.meta?.variant).toBeUndefined();
    expect(pasted.meta?.variantProps).toBeUndefined();
  });

  it('keeps instanceOf when the master still exists in the target document', () => {
    const target = at('target', 0, 0);
    const master = at('m', 100, 100);
    const inst = at('i', 5, 5);
    inst.meta = { instanceOf: 'm' };

    const result = pasteToReplaceLayers([target, master], [inst], ['target'])!;
    const pasted = result.layers.find((l) => l.id !== 'm')!;
    expect(pasted.meta?.instanceOf).toBe('m');
  });
});
