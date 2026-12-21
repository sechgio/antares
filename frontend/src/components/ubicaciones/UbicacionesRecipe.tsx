import { useState } from 'react';
import DesktopRecipeActions, { RECIPE_ERROR } from '../ui/DesktopRecipeActions';
import { DEFAULT_STYLES, MAP_PROVIDERS, type CustomStyles, type OutputMode } from './ubicacionesTypes';

const STORAGE_KEY = 'antares:ubicaciones:recipe:v1';
const TEXT_STYLE = DEFAULT_STYLES.texts.cod_componente;

export interface UbicacionesRecipeSettings {
  formato: 'vertical' | 'horizontal';
  outputMode: OutputMode;
  zoom: number;
  provider: string;
  geocode: boolean;
  geocodeCountry: string;
  customStyles: CustomStyles;
}

interface UbicacionesRecipeData {
  version: 1;
  settings: UbicacionesRecipeSettings;
  columns: string[];
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(RECIPE_ERROR);
  return value as Record<string, unknown>;
}

function copyStyle<T extends Record<string, number | string | boolean>>(shape: T, value: unknown): T {
  const input = record(value);
  const pairs = Object.entries(shape).map(([key, fallback]) => {
    const current = input[key];
    if (typeof fallback === 'number' && typeof current === 'number' && Number.isFinite(current)) return [key, current];
    if (typeof fallback === 'boolean' && typeof current === 'boolean') return [key, current];
    if (typeof fallback === 'string' && typeof current === 'string' && /^(?:#[a-f0-9]{3,8})?$/i.test(current)) {
      return [key, current];
    }
    return [key, fallback];
  });
  return Object.fromEntries(pairs) as T;
}

function sanitizeSettings(value: unknown): UbicacionesRecipeSettings {
  const { formato, outputMode, zoom, provider, geocode, geocodeCountry, customStyles } = record(value);
  if (
    (formato !== 'vertical' && formato !== 'horizontal') ||
    (outputMode !== 'individual' && outputMode !== 'consolidado') ||
    typeof zoom !== 'number' ||
    !Number.isFinite(zoom) ||
    typeof provider !== 'string' ||
    !MAP_PROVIDERS.some((p) => p.id === provider) ||
    typeof geocode !== 'boolean' ||
    typeof geocodeCountry !== 'string' ||
    !/^(?:[a-z]{2}(?:,[a-z]{2})*)?$/i.test(geocodeCountry)
  ) {
    throw new Error(RECIPE_ERROR);
  }
  const { texts, pin, map, layout } = record(customStyles);
  const fields = record(texts);
  return {
    formato,
    outputMode,
    zoom,
    provider,
    geocode,
    geocodeCountry,
    customStyles: {
      texts: {
        cod_componente: copyStyle(TEXT_STYLE, fields.cod_componente),
        direccion: copyStyle(DEFAULT_STYLES.texts.direccion, fields.direccion),
        localidad: copyStyle(DEFAULT_STYLES.texts.localidad, fields.localidad),
        distrito: copyStyle(DEFAULT_STYLES.texts.distrito, fields.distrito),
      },
      pin: copyStyle({ color: '', scale: 0.15, offsetX: 0, offsetY: 0, visible: true }, pin),
      map: copyStyle({ overlayAlpha: 120, overlayColor: '#F6F6F6' }, map),
      layout: copyStyle({ lineSpacing: 180, lineGap: 0.7, yStart: 120 }, layout),
    },
  };
}

function readRecipe(value: unknown): UbicacionesRecipeData {
  const { version, settings, columns } = record(value);
  if (
    version !== 1 ||
    !Array.isArray(columns) ||
    columns.length > 256 ||
    !columns.every((col: unknown) => typeof col === 'string' && col.length <= 240)
  ) {
    throw new Error(RECIPE_ERROR);
  }
  return { version: 1, settings: sanitizeSettings(settings), columns };
}

export function UbicacionesRecipe({
  settings,
  columns,
  onApply,
  disabled,
}: {
  settings: UbicacionesRecipeSettings;
  columns?: string[];
  onApply: (settings: UbicacionesRecipeSettings) => void;
  disabled?: boolean;
}) {
  const [previousColumns, setPreviousColumns] = useState<string[]>([]);
  const missing = columns && previousColumns.filter((heading) => !columns.includes(heading));

  return (
    <div className="space-y-1">
      <DesktopRecipeActions
        storageKey={STORAGE_KEY}
        read={readRecipe}
        capture={() => readRecipe({ version: 1, settings, columns: columns ?? [] })}
        onApply={(recipe) => {
          onApply(recipe.settings);
          setPreviousColumns(recipe.columns);
        }}
        disabled={disabled}
      />
      {missing && missing.length > 0 && (
        <p role="status" className="text-2xs text-[var(--accent-yellow)]">
          Columnas de la configuración anterior que ya no están: {missing.join(', ')}. Revisa el Excel antes de generar.
        </p>
      )}
    </div>
  );
}
