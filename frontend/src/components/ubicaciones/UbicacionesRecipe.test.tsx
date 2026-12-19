import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UbicacionesRecipe, type UbicacionesRecipeSettings } from './UbicacionesRecipe';
import { DEFAULT_STYLES } from './ubicacionesTypes';

const settings: UbicacionesRecipeSettings = {
  formato: 'horizontal',
  outputMode: 'individual',
  zoom: 17,
  provider: 'osm',
  geocode: false,
  geocodeCountry: 'pe',
  customStyles: DEFAULT_STYLES,
};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('configuración reusable de Ubicaciones', () => {
  it('persiste solo opciones permitidas y las aplica explícitamente después de volver a abrir', () => {
    const saveOnly = { ...settings, outputDir: 'C:\\privado', apiKeys: { osm: 'token-secreto' }, lat: '-12' };
    const apply = vi.fn();
    const initial = render(<UbicacionesRecipe settings={saveOnly} columns={['Latitud', 'Longitud']} onApply={apply} />);
    fireEvent.click(screen.getByRole('button', { name: 'Recordar configuración' }));
    expect(apply).not.toHaveBeenCalled();
    expect(localStorage.getItem('antares:ubicaciones:recipe:v1')).not.toMatch(/token-secreto|outputDir|"lat":/);
    initial.unmount();
    render(<UbicacionesRecipe settings={{ ...settings, zoom: 13 }} columns={['Latitud']} onApply={apply} />);
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Usar configuración anterior' }));
    expect(apply).toHaveBeenCalledWith(settings);
    expect(screen.getByText(/ya no están: Longitud/)).toBeInTheDocument();
  });

  it('conserva una receta de versión desconocida sin sustituirla', () => {
    const stored = '{"version":2}';
    localStorage.setItem('antares:ubicaciones:recipe:v1', stored);
    render(<UbicacionesRecipe settings={settings} onApply={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Usar configuración anterior' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Recordar configuración' }));
    expect(localStorage.getItem('antares:ubicaciones:recipe:v1')).toBe(stored);
  });
});
