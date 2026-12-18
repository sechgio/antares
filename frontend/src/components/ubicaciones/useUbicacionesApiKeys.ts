import { useEffect, useRef, useState } from 'react';

import { useToast } from '../../hooks/useToast';
import { api } from '../../api';
import { clearPlaintextApiKeys, LS_API_KEYS, LS_GOOGLE_MAPS_KEY } from './ubicacionesTypes';

function readLegacyPlaintextApiKeys(): Record<string, string> {
  const saved = localStorage.getItem(LS_API_KEYS);
  const google = localStorage.getItem(LS_GOOGLE_MAPS_KEY);
  const out: Record<string, string> = google ? { google } : {};
  if (!saved) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(saved);
  } catch {
    throw new Error('No se pudo leer la configuración anterior de mapas.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Formato de claves de mapas desconocido.');
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') throw new Error('Clave de mapas inválida.');
    if (value.trim()) out[key] = value;
  }
  return out;
}

async function saveKeys(keys: Record<string, string>) {
  const response = await api.ubicacionesKeysSet(keys);
  if (response.storage_confidential === false || !Object.keys(keys).every((key) => response.configured?.[key])) {
    throw new Error('No se pudo confirmar el guardado cifrado de las claves de mapas.');
  }
  return response;
}

export async function migratePlaintextApiKeys(): Promise<void> {
  const migrated = readLegacyPlaintextApiKeys();
  if (Object.keys(migrated).length === 0) return;
  await saveKeys(migrated);
  clearPlaintextApiKeys();
}

export function useUbicacionesApiKeys() {
  const { addToast } = useToast();
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
  const [keysConfigured, setKeysConfigured] = useState<Record<string, boolean>>({});
  const [storageConfidential, setStorageConfidential] = useState(true);
  const apiKeysHydratedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        await migratePlaintextApiKeys();

        const { keys: secureKeys, configured, storage_confidential } = await api.ubicacionesKeysGet();
        if (cancelled) return;
        setStorageConfidential(storage_confidential !== false);

        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(secureKeys || {})) {
          if (configured?.[k]) next[k] = '';
          else if (typeof v === 'string' && v && !v.startsWith('••••')) next[k] = v;
        }
        setApiKeys(next);
        setKeysConfigured(configured || {});
        apiKeysHydratedRef.current = true;
      } catch {
        if (!cancelled) addToast({ type: 'error', message: 'No se pudieron cargar las claves de mapas.' });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [addToast]);

  useEffect(() => {
    if (!apiKeysHydratedRef.current) return;
    const dirty: Record<string, string> = {};
    for (const [k, v] of Object.entries(apiKeys)) {
      const s = String(v || '').trim();
      if (s && !s.startsWith('••••')) dirty[k] = s;
    }
    if (Object.keys(dirty).length === 0) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      saveKeys(dirty).then((resp) => {
        if (cancelled) return;
        if (resp?.configured) setKeysConfigured(resp.configured);
        setApiKeys((prev) => {
          const next = { ...prev };
          for (const k of Object.keys(dirty)) next[k] = '';
          return next;
        });
      }).catch(() => {
        console.error('Failed to persist ubicaciones API keys');
        if (!cancelled) addToast({ type: 'error', message: 'No se guardaron las claves de mapas.' });
      });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [apiKeys, addToast]);

  return { apiKeys, setApiKeys, keysConfigured, storageConfidential };
}
