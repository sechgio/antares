import type { DesignCanvas } from './designApi';

// The backend stores each canvas image once and writes img/<sha256>.<ext> in the
// board html. The editor works with data: URIs, so this module translates at the
// IPC edge: an image the backend already holds travels as its short reference,
// and a reference coming back is resolved from this cache or fetched once.

const DATA_IMAGE = /data:image\/(png|jpeg|gif|webp|avif|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})/g;
const ASSET_REF = /\bimg\/([0-9a-f]{64}\.(?:png|jpg|gif|webp|avif|svg))\b/g;
const EXT: Record<string, string> = {
  png: 'png',
  jpeg: 'jpg',
  gif: 'gif',
  webp: 'webp',
  avif: 'avif',
  'svg+xml': 'svg',
};
const MIME: Record<string, string> = Object.fromEntries(Object.entries(EXT).map(([mime, ext]) => [ext, mime]));
const MAX_NAMES_PER_CALL = 50;

export type FetchAssets = (names: string[]) => Promise<{ assets: Record<string, string> }>;

export function createAssetBridge(fetchAssets: FetchAssets) {
  const dataByName = new Map<string, string>();
  const nameByData = new Map<string, string>();
  const onServer = new Set<string>();

  async function nameOf(dataUrl: string, mime: string, base64: string): Promise<string | null> {
    const known = nameByData.get(dataUrl);
    if (known) return known;
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
    const name = `${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}.${EXT[mime]}`;
    nameByData.set(dataUrl, name);
    dataByName.set(name, dataUrl);
    return name;
  }

  async function mapBoards(canvas: DesignCanvas, fn: (html: string) => Promise<string>): Promise<DesignCanvas> {
    const boards = Object.fromEntries(
      await Promise.all(
        Object.entries(canvas.boards).map(
          async ([name, board]) => [name, { ...board, html: await fn(board.html) }] as const,
        ),
      ),
    );
    return { ...canvas, boards };
  }

  async function toRefs(canvas: DesignCanvas): Promise<DesignCanvas> {
    return mapBoards(canvas, async (html) => {
      const names = new Map<string, string>();
      for (const [dataUrl, mime, base64] of html.matchAll(DATA_IMAGE)) {
        const name = names.has(dataUrl) ? null : await nameOf(dataUrl, mime, base64);
        if (name && onServer.has(name)) names.set(dataUrl, name);
      }
      return names.size
        ? html.replace(DATA_IMAGE, (dataUrl) => (names.has(dataUrl) ? `img/${names.get(dataUrl)}` : dataUrl))
        : html;
    });
  }

  async function fromRefs(canvas: DesignCanvas): Promise<DesignCanvas> {
    const wanted = new Set<string>();
    for (const board of Object.values(canvas.boards))
      for (const [, name] of board.html.matchAll(ASSET_REF)) wanted.add(name);
    wanted.forEach((name) => onServer.add(name));
    const missing = [...wanted].filter((name) => !dataByName.has(name));
    for (let i = 0; i < missing.length; i += MAX_NAMES_PER_CALL) {
      const { assets } = await fetchAssets(missing.slice(i, i + MAX_NAMES_PER_CALL));
      for (const [name, base64] of Object.entries(assets)) {
        const dataUrl = `data:image/${MIME[name.split('.').pop() ?? '']};base64,${base64}`;
        dataByName.set(name, dataUrl);
        nameByData.set(dataUrl, name);
      }
    }
    return mapBoards(canvas, async (html) =>
      html.replace(ASSET_REF, (ref, name: string) => dataByName.get(name) ?? ref),
    );
  }

  return { toRefs, fromRefs };
}
