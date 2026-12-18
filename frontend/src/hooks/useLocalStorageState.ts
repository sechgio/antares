import { useEffect, useRef, useState } from 'react';

export function useLocalStorageState<T>(
  key: string,
  options: {
    parse: (raw: string) => T;
    fallback: T;
    serialize?: (value: T) => string | null;
  },
): [T, React.Dispatch<React.SetStateAction<T>>] {
  const { parse, fallback, serialize = (v: T) => JSON.stringify(v) } = options;
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : parse(raw);
    } catch {
      throw new Error('No se pudo leer la configuración local. Se conserva la copia original.');
    }
  });
  const serializeRef = useRef(serialize);
  serializeRef.current = serialize;

  useEffect(() => {
    try {
      const serialized = serializeRef.current(value);
      if (serialized === null) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, serialized);
      }
    } catch {
      throw new Error('No se pudo guardar la configuración local. Comprueba el espacio disponible.');
    }
  }, [key, value]);

  return [value, setValue];
}
