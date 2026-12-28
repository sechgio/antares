import { agentApi, type AgentImageArtifact } from '../../api/agentApi';
import { apiRetryAfterMs } from '../../api/core';

export type PreviewRequest = {
  sessionId: string;
  artifactId: string;
  fileIndex: number;
  file: AgentImageArtifact['files'][number];
  fullSize: boolean;
};

type Entry = { promise: Promise<string>; src?: string };
type Pool = { entries: Map<string, Entry>; bytes: number; maxBytes: number };

// @external(V8) Las URL de datos en ASCII pueden ocupar un byte por carácter.
const pools = {
  thumb: { entries: new Map(), bytes: 0, maxBytes: 16 * 1024 * 1024 } as Pool,
  full: { entries: new Map(), bytes: 0, maxBytes: 48 * 1024 * 1024 } as Pool,
};
const MAX_RETRIES = 2;
const MAX_RETRY_DELAY_MS = 5_000;

export function _resetImagePreviewCache() {
  for (const pool of Object.values(pools)) {
    pool.entries.clear();
    pool.bytes = 0;
  }
}

const poolFor = (request: PreviewRequest) => (request.fullSize ? pools.full : pools.thumb);
const keyFor = ({ sessionId, artifactId, fileIndex, file }: PreviewRequest) =>
  `${sessionId}:${artifactId}:${fileIndex}:${file.sha256}`;

export function previewKey(request: PreviewRequest) {
  return `${keyFor(request)}:${request.fullSize ? 'full' : 'thumb'}`;
}

export function readyPreview(request: PreviewRequest) {
  return poolFor(request).entries.get(keyFor(request))?.src;
}

function trim(pool: Pool, keep: string) {
  for (const [key, entry] of pool.entries) {
    if (pool.bytes <= pool.maxBytes) return;
    if (key === keep || entry.src === undefined) continue;
    pool.entries.delete(key);
    pool.bytes -= entry.src.length;
  }
}

async function fetchPreview({ sessionId, artifactId, fileIndex, file, fullSize }: PreviewRequest): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await agentApi.agentArtifactAction({
        session_id: sessionId,
        artifact_id: artifactId,
        file_index: fileIndex,
        sha256: file.sha256,
        action: 'preview',
        full_size: fullSize,
      });
      if (!result.png_base64 || result.sha256 !== file.sha256)
        throw new Error('La imagen recibida no coincide con el resultado');
      return `data:image/png;base64,${result.png_base64}`;
    } catch (err) {
      const delay = apiRetryAfterMs(err);
      if (delay === null || attempt >= MAX_RETRIES) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.min(delay, MAX_RETRY_DELAY_MS)));
    }
  }
}

export function loadPreview(request: PreviewRequest): Promise<string> {
  const pool = poolFor(request);
  const key = keyFor(request);
  const hit = pool.entries.get(key);
  if (hit) {
    pool.entries.delete(key);
    pool.entries.set(key, hit);
    return hit.promise;
  }
  const entry: Entry = {
    promise: fetchPreview(request).then((src) => {
      if (pool.entries.get(key) === entry) {
        entry.src = src;
        pool.bytes += src.length;
        trim(pool, key);
      }
      const image = new Image();
      image.src = src;
      void image.decode?.().catch(() => console.warn('No se pudo precargar la imagen.'));
      return src;
    }),
  };
  entry.promise.catch(() => {
    if (pool.entries.get(key) === entry) pool.entries.delete(key);
  });
  pool.entries.set(key, entry);
  return entry.promise;
}
