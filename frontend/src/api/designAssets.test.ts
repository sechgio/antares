import { describe, expect, it, vi } from 'vitest';
import type { DesignCanvas } from './designApi';
import { createAssetBridge } from './designAssets';

const base64 = btoa(String.fromCharCode(...Array.from({ length: 2048 }, (_, i) => i % 251)));
const dataUrl = `data:image/png;base64,${base64}`;
const other = `data:image/jpeg;base64,${btoa('otra imagen')}`;

async function nameOf(b64: string, ext: string): Promise<string> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return `${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}.${ext}`;
}

function canvas(html: string): DesignCanvas {
  return {
    version: 1,
    kind: 'canvas',
    id: 'c1',
    title: 'App',
    prompt: '',
    updatedAt: '',
    boards: { 'Home.html': { x: 0, y: 0, w: 10, h: 10, html } },
    order: ['Home.html'],
    notes: {},
  };
}

describe('createAssetBridge', () => {
  it('resuelve una referencia una sola vez y la reutiliza', async () => {
    const name = await nameOf(base64, 'png');
    const fetchAssets = vi.fn(async () => ({ assets: { [name]: base64 } }));
    const bridge = createAssetBridge(fetchAssets);
    const shown = await bridge.fromRefs(canvas(`<img src="img/${name}"><img src="img/${name}">`));
    expect(shown.boards['Home.html'].html).toBe(`<img src="${dataUrl}"><img src="${dataUrl}">`);
    await bridge.fromRefs(canvas(`<img src="img/${name}">`));
    expect(fetchAssets).toHaveBeenCalledTimes(1);
    expect(fetchAssets).toHaveBeenCalledWith([name]);
  });

  it('envía como referencia solo las imágenes que el backend ya tiene', async () => {
    const name = await nameOf(base64, 'png');
    const fetchAssets = vi.fn(async () => ({ assets: {} }));
    const bridge = createAssetBridge(fetchAssets);
    const html = `<img src="${dataUrl}"><img src="${other}">`;
    expect((await bridge.toRefs(canvas(html))).boards['Home.html'].html).toBe(html);

    const back = await bridge.fromRefs(canvas(`<img src="img/${name}"><img src="${other}">`));
    expect(back.boards['Home.html'].html).toBe(html);
    expect(fetchAssets).not.toHaveBeenCalled();
    expect((await bridge.toRefs(canvas(html))).boards['Home.html'].html).toBe(
      `<img src="img/${name}"><img src="${other}">`,
    );
  });

  it('deja la referencia si el backend ya no tiene la imagen', async () => {
    const bridge = createAssetBridge(async () => ({ assets: {} }));
    const ref = `img/${'a'.repeat(64)}.png`;
    expect((await bridge.fromRefs(canvas(`<img src="${ref}">`))).boards['Home.html'].html).toBe(`<img src="${ref}">`);
  });
});
