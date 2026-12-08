import { reportFrontendError } from '../../../utils/observability';
import { isIndexedDbAvailable, runIdbWrite } from '../../../utils/persistence';
import { DEFAULT_CUADRANTE_LABEL } from '../constants';
import type { EvidenciaSession, StoredLogo, StoredSession } from '../types';
import { migrateLegacyCuadrante } from './cuadranteRanges';
import type { ImageAsset } from '@/types/imageAssets';
import { errorMessage } from '@/utils/errors';

const DB_NAME = 'antares_evidencia_volanteo';
const DB_VERSION = 1;
const STORE = 'sessions';
const SESSION_KEY = 'current';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function assetToStored(asset: ImageAsset): StoredLogo {
  return { name: asset.file.name, type: asset.file.type, blob: asset.file };
}

function storedToAsset(stored: StoredLogo): ImageAsset {
  const file = new File([stored.blob], stored.name, { type: stored.type || 'application/octet-stream' });
  return { file, objectUrl: URL.createObjectURL(file) };
}

export function sessionToStored(session: EvidenciaSession): StoredSession {
  return {
    title: session.title,
    cuadranteLabel: session.cuadranteLabel,
    showCuadranteLabel: session.showCuadranteLabel,
    cuadranteRanges: session.cuadranteRanges,
    logoLeft: session.logoLeft ? assetToStored(session.logoLeft) : null,
    logoRight: session.logoRight ? assetToStored(session.logoRight) : null,
    images: session.images.map(assetToStored),
    updatedAt: session.updatedAt,
  };
}

export function storedToSession(stored: StoredSession): EvidenciaSession {
  return {
    title: stored.title,
    cuadranteLabel: stored.cuadranteLabel?.trim() ? stored.cuadranteLabel : DEFAULT_CUADRANTE_LABEL,
    showCuadranteLabel: stored.showCuadranteLabel !== false,
    cuadranteRanges: migrateLegacyCuadrante(stored.cuadrante, stored.cuadranteRanges),
    logoLeft: stored.logoLeft ? storedToAsset(stored.logoLeft) : null,
    logoRight: stored.logoRight ? storedToAsset(stored.logoRight) : null,
    images: stored.images.map(storedToAsset),
    updatedAt: stored.updatedAt,
  };
}

export async function loadSession(): Promise<StoredSession | null> {
  if (!isIndexedDbAvailable()) return null;
  const db = await openDb();
  return new Promise<StoredSession | null>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(SESSION_KEY);
    request.onsuccess = () => resolve((request.result as StoredSession | undefined) ?? null);
    request.onerror = () => reject(request.error);
  }).finally(() => db.close());
}

export async function saveSession(session: EvidenciaSession): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const stored = sessionToStored({ ...session, updatedAt: Date.now() });
    await runIdbWrite(openDb, STORE, (os) => os.put(stored, SESSION_KEY));
  } catch (err) {
    reportFrontendError({
      kind: 'storage_error',
      view: 'evidencia-volanteo.save',
      name: err instanceof Error ? err.name : 'StorageError',
      message: errorMessage(err, String(err)),
    });
    throw err;
  }
}
