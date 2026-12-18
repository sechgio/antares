export function readProgress(key: string): Record<string, number> | null {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.values(value).every(Number.isFinite)) {
    throw new Error('Los marcadores de lectura tienen un formato desconocido.');
  }
  return value;
}
