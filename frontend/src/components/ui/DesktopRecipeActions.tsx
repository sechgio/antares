import { useState } from 'react';
import { errorMessage } from '@/utils/errors';
import Button from './Button';

interface DesktopRecipeActionsProps<T> {
  storageKey: string;
  read: (value: unknown) => T;
  capture: () => T;
  onApply: (recipe: T) => void | Promise<void>;
  canSave?: boolean;
  disabled?: boolean;
}

function readStoredRecipe<T>(storageKey: string, read: (value: unknown) => T): T | null {
  const raw = localStorage.getItem(storageKey);
  return raw === null ? null : read(JSON.parse(raw));
}

function hasStoredRecipe<T>(storageKey: string, read: (value: unknown) => T) {
  try {
    return readStoredRecipe(storageKey, read) !== null;
  } catch (error: unknown) {
    return errorMessage(error, 'No se pudo leer la configuración local.');
  }
}

export const RECIPE_ERROR = 'No se reconoce esta configuración guardada. Se conserva la copia original.';

export default function DesktopRecipeActions<T>({
  storageKey,
  read,
  capture,
  onApply,
  canSave = true,
  disabled = false,
}: DesktopRecipeActionsProps<T>) {
  const [available, setAvailable] = useState(() => hasStoredRecipe(storageKey, read));
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [restoring, setRestoring] = useState(false);

  function save() {
    setError('');
    setMessage('');
    try {
      readStoredRecipe(storageKey, read);
      localStorage.setItem(storageKey, JSON.stringify(capture()));
      setAvailable(true);
      setMessage('Configuración guardada.');
    } catch (failure: unknown) {
      setError(errorMessage(failure, 'No se pudo guardar la configuración.'));
    }
  }

  async function apply() {
    setError('');
    setMessage('');
    setRestoring(true);
    try {
      const recipe = readStoredRecipe(storageKey, read);
      if (!recipe) throw new Error('Ya no hay una configuración guardada.');
      await onApply(recipe);
      setMessage('Configuración recuperada. No se ejecutó ninguna exportación.');
    } catch (failure: unknown) {
      setError(errorMessage(failure, 'No se pudo recuperar la configuración.'));
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div aria-label="Configuración reutilizable" className="space-y-1">
      <div className="flex flex-wrap gap-1">
        <Button variant="secondary" size="sm" disabled={disabled || restoring || !canSave} onClick={save}>
          Recordar configuración
        </Button>
        <Button variant="secondary" size="sm" disabled={disabled || restoring || available !== true} onClick={apply}>
          Usar configuración anterior
        </Button>
      </div>
      {typeof available === 'string' && !error && (
        <p role="alert" className="text-2xs">
          {available}
        </p>
      )}
      {error && (
        <p role="alert" className="text-2xs text-[var(--accent-red)]">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-2xs text-[var(--text-muted)]">
          {message}
        </p>
      )}
    </div>
  );
}
