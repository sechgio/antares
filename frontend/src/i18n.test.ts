import { describe, expect, it } from 'vitest';
import { t, useTranslation } from './i18n';

describe('t', () => {
  it('interpola los valores y conserva los demás caracteres', () => {
    expect(t('appearance.presetApplied', { name: 'Noche' })).toBe('Estilo "Noche" aplicado');
    expect(t('optimizer.queue.included', { count: 0 })).toContain('0');
  });

  it('un valor ausente queda vacío y los patrones de reemplazo se tratan como texto', () => {
    expect(t('appearance.presetApplied')).toBe('Estilo "" aplicado');
    expect(t('appearance.presetApplied', { name: '$&{{x}}' })).toBe('Estilo "$&{{x}}" aplicado');
  });

  it('una clave desconocida usa defaultValue y, sin él, la propia clave', () => {
    expect(t('no.existe', { defaultValue: 'Hola {{name}}', name: 'Ana' })).toBe('Hola Ana');
    expect(t('no.existe')).toBe('no.existe');
    expect(t('toString')).toBe('toString');
  });

  it('useTranslation mantiene estable la función', () => {
    expect(useTranslation().t).toBe(t);
    expect(useTranslation()).toBe(useTranslation());
  });
});
