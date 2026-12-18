import { notifyFailure } from '../../../utils/notifyFailure';
const STORAGE_KEY = 'espacios:focusTarget';
export const ESPACIOS_FOCUS_EVENT = 'espacios:focus';

interface EspaciosFocusTarget {
  tareaId?: string | null;
  proyectoId?: string | null;
  espacioId?: string | null;
}

export function writeEspaciosFocusTarget(target: EspaciosFocusTarget): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(target));
  } catch {
    notifyFailure('No se pudo guardar la selección de Espacios.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(ESPACIOS_FOCUS_EVENT));
  }
}

export function consumeEspaciosFocusTarget(): EspaciosFocusTarget | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(STORAGE_KEY);
    const parsed = JSON.parse(raw) as EspaciosFocusTarget;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    console.warn('No se pudo recuperar la selección de Espacios.');
    return null;
  }
}
