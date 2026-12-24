import { useRef } from 'react';

export function useGuardedSubmit<Args extends unknown[]>(
  keyFor: (...args: Args) => string,
  submit: (...args: Args) => Promise<void>,
) {
  const pending = useRef(new Set<string>());
  return async (...args: Args) => {
    const key = keyFor(...args);
    if (pending.current.has(key)) {
      throw new Error('Este guardado sigue en curso. Espera a que termine para volver a intentarlo.');
    }
    pending.current.add(key);
    try {
      await submit(...args);
    } finally {
      pending.current.delete(key);
    }
  };
}
