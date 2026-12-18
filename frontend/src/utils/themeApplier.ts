import defaultThemeJson from '../../../shared/default-theme.json';
import type { ThemeConfig } from '../types';

export type ThemeMode = 'dark' | 'light' | 'system';
export type ThemeDensity = 'compact' | 'comfortable' | 'spacious';

export const DEFAULT_THEME: ThemeConfig = defaultThemeJson as ThemeConfig;

export const CUSTOM_ACCENT_KEY = 'custom';
export const THEME_CSS_CACHE_KEY = 'hc_theme_css_cache';
export const THEME_ACTIVE_CACHE_KEY = 'hc_theme_active_cache';
export const THEME_MODE_CACHE_KEY = 'hc_theme_mode';
export const THEME_DENSITY_CACHE_KEY = 'hc_theme_density';

const DEFAULT_CONTRAST = 60;
export const DEFAULT_THEME_DENSITY: ThemeDensity = 'comfortable';
const DENSITY_SCALE: Record<ThemeDensity, string> = {
  compact: '0.88',
  comfortable: '1',
  spacious: '1.12',
};

export const DEFAULT_INTERFACE_FONT_SIZE = 14;
export const DEFAULT_INTERFACE_FONT = 'Inter, "Segoe UI", system-ui, sans-serif';
export const DEFAULT_CODE_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const LEGACY_DEFAULT_INTERFACE_FONTS = new Set([
  '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  '-apple-system, BlinkMacSystemFont',
]);
const LEGACY_DEFAULT_CODE_FONTS = new Set([
  'ui-monospace, SFMono-Regular, Consolas, monospace',
  'ui-monospace, SFMono-Regular',
]);

export function interfaceFontFor(value?: string) {
  const trimmed = value?.trim();
  return trimmed && !LEGACY_DEFAULT_INTERFACE_FONTS.has(trimmed) ? trimmed : DEFAULT_INTERFACE_FONT;
}

export function codeFontFor(value?: string) {
  const trimmed = value?.trim();
  return trimmed && !LEGACY_DEFAULT_CODE_FONTS.has(trimmed) ? trimmed : DEFAULT_CODE_FONT;
}

const MIN_TEXT_CONTRAST = 4.5;
const MIN_UI_CONTRAST = 3;

export const ACCENTS = [
  { key: 'azure', label: 'Azul', color: '#116DD2', hover: '#0C58AA', light: '#1784FB', dark: '#085AB2' },
  { key: 'graphite', label: 'Grafito', color: '#475467', hover: '#344054', light: '#D0D5DD', dark: '#101828' },
  { key: 'teal', label: 'Turquesa', color: '#14B8A6', hover: '#0F766E', light: '#5EEAD4', dark: '#115E59' },
  { key: 'green', label: 'Lima', color: '#84CC16', hover: '#65A30D', light: '#BEF264', dark: '#365314' },
  { key: 'amber', label: 'Ámbar', color: '#F59E0B', hover: '#D97706', light: '#FCD34D', dark: '#92400E' },
  { key: 'rose', label: 'Rosa', color: '#F43F5E', hover: '#E11D48', light: '#FDA4AF', dark: '#9F1239' },
  { key: 'indigo', label: 'Índigo', color: '#6366F1', hover: '#4F46E5', light: '#A5B4FC', dark: '#3730A3' },
  { key: 'cyan', label: 'Cian', color: '#06B6D4', hover: '#0891B2', light: '#67E8F9', dark: '#0E7490' },
  { key: 'pink', label: 'Fucsia', color: '#EC4899', hover: '#DB2777', light: '#F9A8D4', dark: '#BE185D' },
  { key: 'emerald', label: 'Esmeralda', color: '#10B981', hover: '#059669', light: '#6EE7B7', dark: '#047857' },
  { key: 'orange', label: 'Naranja', color: '#F97316', hover: '#EA580C', light: '#FDBA74', dark: '#9A3412' },
  { key: 'red', label: 'Rojo', color: '#EF4444', hover: '#DC2626', light: '#FCA5A5', dark: '#B91C1C' },
];

const LEGACY_ACCENT_KEYS: Record<string, string> = { violet: 'azure', blue: 'graphite' };
const DEFAULT_ACCENT_KEY = 'azure';

const LIGHT_THEME = {
  bg: '#FCFCFC',
  bg_secondary: '#FFFFFF',
  bg_elevated: '#F1F1F1',
  bg_input: '#E8E8E8',
  fg: '#1C1C1C',
  fg_muted: '#808080',
  fg_secondary: '#656565',
  fg_tertiary: '#A4A4A4',
  border: '#E4E4E4',
} satisfies Partial<ThemeConfig>;

const INFO_COLOR = '#3B82F6';

function systemPrefersDark() {
  if (typeof window === 'undefined' || !window.matchMedia) return true;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function canonicalAccentKey(value?: string) {
  return value ? LEGACY_ACCENT_KEYS[value] || value : value;
}

function selectedAccent(key: string) {
  const canonical = canonicalAccentKey(key);
  return ACCENTS.find((item) => item.key === canonical) || ACCENTS[0];
}

function isKnownAccentKey(value?: string) {
  const canonical = canonicalAccentKey(value);
  return ACCENTS.some((item) => item.key === canonical);
}

function normalizeAccentKey(value?: string) {
  if (value === CUSTOM_ACCENT_KEY) return CUSTOM_ACCENT_KEY;
  return isKnownAccentKey(value) ? canonicalAccentKey(value) || DEFAULT_ACCENT_KEY : CUSTOM_ACCENT_KEY;
}

export function accentKeyForTheme(theme: ThemeConfig, fallback = DEFAULT_ACCENT_KEY) {
  if (theme.accent_key === CUSTOM_ACCENT_KEY) return CUSTOM_ACCENT_KEY;
  if (theme.accent_key && isKnownAccentKey(theme.accent_key)) {
    return canonicalAccentKey(theme.accent_key) as string;
  }
  const byColor = ACCENTS.find((item) => item.color.toLowerCase() === theme.accent?.toLowerCase());
  if (byColor?.key) return byColor.key;
  return theme.accent ? CUSTOM_ACCENT_KEY : normalizeAccentKey(fallback);
}

function hexToRgb(hex: string) {
  const normalized = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) return null;
  return {
    r: Number.parseInt(normalized.slice(0, 2), 16),
    g: Number.parseInt(normalized.slice(2, 4), 16),
    b: Number.parseInt(normalized.slice(4, 6), 16),
  };
}

function relativeLuminance(hex: string) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const channel = (value: number) => {
    const srgb = value / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

function contrastRatio(a: string, b: string) {
  const lighter = Math.max(relativeLuminance(a), relativeLuminance(b));
  const darker = Math.min(relativeLuminance(a), relativeLuminance(b));
  return (lighter + 0.05) / (darker + 0.05);
}

function readableTextFor(background: string, light = '#FFFFFF', dark = '#111827') {
  return contrastRatio(background, dark) >= contrastRatio(background, light) ? dark : light;
}

function clamp(value: number) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function shadeHex(hex: string, amount: number) {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const shift = amount * 255;
  const next = [rgb.r + shift, rgb.g + shift, rgb.b + shift]
    .map((value) => clamp(value).toString(16).padStart(2, '0'))
    .join('');
  return `#${next}`;
}

export function normalizeHexColor(value: string) {
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toUpperCase() : null;
}

function normalizeContrast(value?: string) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_CONTRAST;
  return Math.max(1, Math.min(100, Math.round(parsed)));
}

export function normalizeThemeDensity(value?: string): ThemeDensity {
  return value === 'compact' || value === 'spacious' ? value : DEFAULT_THEME_DENSITY;
}

function mixHexColors(from: string, to: string, amount: number) {
  const left = hexToRgb(from);
  const right = hexToRgb(to);
  if (!left || !right) return from;

  const weight = Math.max(0, Math.min(1, amount));
  return `#${[left.r, left.g, left.b]
    .map((channel, index) => clamp(channel + (([right.r, right.g, right.b][index] - channel) * weight)).toString(16).padStart(2, '0'))
    .join('')}`.toUpperCase();
}

function applyContrastToColor(color: string, foreground: string, background: string, value: number) {
  if (value === DEFAULT_CONTRAST) return color;

  const target = value > DEFAULT_CONTRAST ? foreground : background;
  const amount = value > DEFAULT_CONTRAST
    ? (value - DEFAULT_CONTRAST) / (100 - DEFAULT_CONTRAST)
    : (DEFAULT_CONTRAST - value) / (DEFAULT_CONTRAST - 1);
  return mixHexColors(color, target, amount);
}

function ensureContrast(color: string, backgrounds: string[], min: number, toward: string) {
  const passes = (candidate: string) => backgrounds.every((background) => contrastRatio(candidate, background) >= min);
  let next = color;
  for (let amount = 0.04; !passes(next) && amount <= 1; amount += 0.04) {
    next = mixHexColors(color, toward, amount);
  }
  return passes(next) ? next : toward;
}

function isThemeConfig(value: unknown): value is ThemeConfig {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ThemeConfig>;
  return typeof candidate.bg === 'string' && typeof candidate.fg === 'string' && typeof candidate.accent === 'string';
}

function parseCachedTheme(cached: string): ThemeConfig | null {
  const parsed = JSON.parse(cached) as unknown;
  if (!isThemeConfig(parsed)) return null;
  if (!('preferences' in parsed)) return parsed;
  const { preferences, ...renderedTheme } = parsed;
  return isThemeConfig(preferences) ? preferences : renderedTheme;
}

export function readCachedActiveTheme() {
  if (typeof window === 'undefined') return null;
  try {
    const cached = localStorage.getItem(THEME_ACTIVE_CACHE_KEY);
    return cached ? parseCachedTheme(cached) : null;
  } catch {
    console.warn('No se pudo leer el tema guardado.');
    return null;
  }
}

export function hasCachedThemeCSS() {
  return Boolean(cachedValue(THEME_CSS_CACHE_KEY));
}

function ensureReadableTheme(theme: ThemeConfig): ThemeConfig {
  const background = theme.bg || DEFAULT_THEME.bg;
  const primary = contrastRatio(background, theme.fg || DEFAULT_THEME.fg) >= MIN_TEXT_CONTRAST
    ? theme.fg
    : readableTextFor(background, '#F8FAFC', '#111827');
  return { ...theme, fg: primary };
}

export function composeThemePreferences(theme: ThemeConfig, mode: ThemeMode, accentKey: string): ThemeConfig {
  const accent = isKnownAccentKey(accentKey) ? selectedAccent(accentKey) : null;
  return ensureReadableTheme({
    ...theme,
    density: normalizeThemeDensity(theme.density),
    mode,
    accent_key: accent?.key || CUSTOM_ACCENT_KEY,
    interface_font: interfaceFontFor(theme.interface_font),
    code_font: codeFontFor(theme.code_font),
    ...(accent
      ? {
          accent: accent.color,
          accent_light: accent.light,
          accent_hover: accent.hover,
          accent_dark: accent.dark,
          orange: accent.light,
        }
      : theme.accent_key === CUSTOM_ACCENT_KEY
        ? {
            accent_light: shadeHex(theme.accent, 0.35),
            accent_hover: shadeHex(theme.accent, -0.15),
            accent_dark: shadeHex(theme.accent, -0.35),
            orange: shadeHex(theme.accent, 0.35),
          }
        : {}),
  } as ThemeConfig);
}

function applyModePalette(preferences: ThemeConfig, mode: ThemeMode): ThemeConfig {
  const useLight = mode === 'light' || (mode === 'system' && !systemPrefersDark());
  return useLight ? ensureReadableTheme({ ...preferences, ...LIGHT_THEME }) : preferences;
}

export function composeTheme(theme: ThemeConfig, mode: ThemeMode, accentKey: string): ThemeConfig {
  return applyModePalette(composeThemePreferences(theme, mode, accentKey), mode);
}

function withDefaults(theme: ThemeConfig): ThemeConfig {
  const filled = { ...theme };
  for (const [key, value] of Object.entries(DEFAULT_THEME)) {
    if (!filled[key]) filled[key] = value;
  }
  return filled;
}

export function computeThemeVars(theme: ThemeConfig, mode: ThemeMode, accentKey: string) {
  const preferences = composeThemePreferences(withDefaults(theme), mode, accentKey);
  const nextTheme = applyModePalette(preferences, mode);
  const isLightTheme = relativeLuminance(nextTheme.bg) > 0.55;
  const fg = nextTheme.fg;
  const bg = nextTheme.bg;
  const surface = nextTheme.bg_secondary;
  const elevated = nextTheme.bg_elevated || shadeHex(surface, isLightTheme ? -0.04 : 0.04).toUpperCase();
  const input = nextTheme.bg_input || shadeHex(surface, isLightTheme ? -0.07 : 0.07).toUpperCase();
  const textSurfaces = [bg, surface, elevated];
  const contrast = normalizeContrast(nextTheme.contrast);
  const density = normalizeThemeDensity(nextTheme.density);
  const towardFg = (color: string) => ensureContrast(color, textSurfaces, MIN_TEXT_CONTRAST, fg);
  const visibleAccent = ensureContrast(nextTheme.accent, [bg], MIN_UI_CONTRAST, isLightTheme ? '#000000' : '#FFFFFF');
  const onAccent = readableTextFor(visibleAccent);
  const accent = ensureContrast(visibleAccent, [onAccent], MIN_TEXT_CONTRAST, onAccent === '#FFFFFF' ? '#000000' : '#FFFFFF');
  const accentText = ensureContrast(nextTheme.accent, textSurfaces, MIN_TEXT_CONTRAST, fg);
  const secondaryText = towardFg(applyContrastToColor(nextTheme.fg_secondary, fg, bg, contrast));
  const mutedText = towardFg(applyContrastToColor(nextTheme.fg_muted, fg, bg, contrast));
  const tertiaryText = ensureContrast(
    applyContrastToColor(nextTheme.fg_tertiary, fg, bg, contrast),
    [bg, surface],
    MIN_UI_CONTRAST,
    fg,
  );
  const controlBorder = ensureContrast(nextTheme.border, [surface, elevated], MIN_UI_CONTRAST, fg);
  const mediumBorder = nextTheme.border_medium || shadeHex(nextTheme.border, isLightTheme ? -0.12 : 0.12).toUpperCase();
  const error = towardFg(nextTheme.error);
  const dangerFill = ensureContrast(nextTheme.error, ['#FFFFFF'], MIN_TEXT_CONTRAST, '#000000');
  const shadowAlpha = isLightTheme ? '14%' : '45%';

  const vars: Record<string, string> = {
    '--bg-base': bg,
    '--bg-surface': surface,
    '--bg-elevated': elevated,
    '--bg-input': input,
    '--text-primary': fg,
    '--text-secondary': secondaryText,
    '--text-muted': mutedText,
    '--text-tertiary': tertiaryText,
    '--text-on-accent': onAccent,
    '--text-on-danger': readableTextFor(dangerFill),
    '--text-on-primary': bg,
    '--accent-primary': accent,
    '--accent-primary-hover': nextTheme.accent_light,
    '--accent-primary-glow': `${accent}33`,
    '--accent-text': accentText,
    '--accent-secondary': towardFg(nextTheme.blue_hover),
    '--accent-blue': towardFg(INFO_COLOR),
    '--accent-green': towardFg(nextTheme.success),
    '--accent-red': error,
    '--danger-fill': dangerFill,
    '--primary-fill': fg,
    '--primary-fill-hover': mixHexColors(fg, bg, 0.12),
    '--accent-yellow': towardFg(nextTheme.warning),
    '--border-subtle': nextTheme.border,
    '--border-medium': mediumBorder,
    '--border-control': controlBorder,
    '--border-active': accent,
    '--shadow-color': `color-mix(in srgb, #000000 ${shadowAlpha}, transparent)`,
    '--scrollbar-thumb': `${nextTheme.fg_muted}55`,
    '--scrollbar-thumb-hover': `${nextTheme.fg_muted}88`,
    '--selection-bg': `${accent}55`,
    '--selection-fg': onAccent,
    '--app-interface-font': nextTheme.interface_font,
    '--app-code-font': nextTheme.code_font,
    '--app-font-size': `${nextTheme.interface_font_size || DEFAULT_INTERFACE_FONT_SIZE}px`,
    '--app-code-font-size': `${nextTheme.code_font_size || '12'}px`,
    '--app-contrast': String(contrast),
    '--app-density-scale': DENSITY_SCALE[density],
  };

  return { theme: nextTheme, preferences, vars, isLightTheme, density };
}

function syncWindowBackground(color: string) {
  const hex = normalizeHexColor(color);
  if (!hex) return;
  window.electronAPI?.setWindowBackground?.(hex).catch(() => console.warn('No se pudo cambiar el fondo de la ventana.'));
}

export function applyThemeToCSS(theme: ThemeConfig, mode: ThemeMode, accentKey: string) {
  const { theme: nextTheme, preferences, vars, isLightTheme, density } = computeThemeVars(theme, mode, accentKey);
  const root = document.documentElement;

  Object.entries(vars).forEach(([cssVar, value]) => {
    root.style.setProperty(cssVar, value);
  });

  root.dataset.themeMode = mode;
  root.dataset.theme = isLightTheme ? 'light' : 'dark';
  root.style.colorScheme = root.dataset.theme;
  root.classList.toggle('theme-light', isLightTheme);
  root.classList.toggle('theme-dark', !isLightTheme);
  root.dataset.pointerCursors = nextTheme.pointer_cursors || 'false';
  root.dataset.sidebarTranslucent = nextTheme.sidebar_translucent || 'false';
  root.dataset.themeDensity = density;
  syncWindowBackground(vars['--bg-base']);

  try {
    localStorage.setItem(THEME_CSS_CACHE_KEY, JSON.stringify(vars));
    localStorage.setItem(THEME_ACTIVE_CACHE_KEY, JSON.stringify({ ...nextTheme, preferences }));
    localStorage.setItem(THEME_MODE_CACHE_KEY, mode);
    localStorage.setItem(THEME_DENSITY_CACHE_KEY, density);
  } catch { console.warn('No se pudo guardar la densidad del tema.'); }
}

export function applyThemeWithCrossfade(apply: () => void): void {
  const root = document.documentElement;
  const swap = () => {
    root.classList.add('theme-switching');
    apply();
    void getComputedStyle(root).color;
    root.classList.remove('theme-switching');
  };
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion || typeof document.startViewTransition !== 'function') {
    swap();
    return;
  }
  document.startViewTransition(swap);
}

export function restoreCachedTheme(): void {
  try {
    const cached = localStorage.getItem(THEME_CSS_CACHE_KEY);
    if (!cached) return;

    const themeVars = JSON.parse(cached) as Record<string, string>;
    Object.entries(themeVars).forEach(([name, value]) => {
      if (name.startsWith('--') && typeof value === 'string') {
        document.documentElement.style.setProperty(name, value);
      }
    });

    const mode = localStorage.getItem(THEME_MODE_CACHE_KEY);
    const density = localStorage.getItem(THEME_DENSITY_CACHE_KEY);
    if (mode) {
      document.documentElement.dataset.themeMode = mode;
      const isLightMode = mode === 'light' || (mode === 'system' && !systemPrefersDark());
      document.documentElement.dataset.theme = isLightMode ? 'light' : 'dark';
      document.documentElement.classList.toggle('theme-light', isLightMode);
      document.documentElement.classList.toggle('theme-dark', !isLightMode);
    }
    if (density) {
      const normalizedDensity = normalizeThemeDensity(density);
      document.documentElement.dataset.themeDensity = normalizedDensity;
      document.documentElement.style.setProperty('--app-density-scale', DENSITY_SCALE[normalizedDensity]);
    }

    const activeRaw = localStorage.getItem(THEME_ACTIVE_CACHE_KEY);
    if (activeRaw) {
      const active = JSON.parse(activeRaw) as Record<string, unknown>;
      if (typeof active.pointer_cursors === 'string') {
        document.documentElement.dataset.pointerCursors = active.pointer_cursors;
      }
      if (typeof active.sidebar_translucent === 'string') {
        document.documentElement.dataset.sidebarTranslucent = active.sidebar_translucent;
      }
      if (typeof active.bg === 'string') {
        const isLightTheme = relativeLuminance(active.bg) > 0.55;
        document.documentElement.dataset.theme = isLightTheme ? 'light' : 'dark';
        document.documentElement.classList.toggle('theme-light', isLightTheme);
        document.documentElement.classList.toggle('theme-dark', !isLightTheme);
      }
      if (typeof active.density === 'string') {
        const normalizedDensity = normalizeThemeDensity(active.density);
        document.documentElement.dataset.themeDensity = normalizedDensity;
        document.documentElement.style.setProperty('--app-density-scale', DENSITY_SCALE[normalizedDensity]);
      }
    }
    syncColorScheme();
  } catch { console.warn('No se pudo aplicar el tema guardado.'); }
}

function syncColorScheme() {
  const root = document.documentElement;
  const resolved = root.dataset.theme;
  if (resolved === 'light' || resolved === 'dark') root.style.colorScheme = resolved;
}

function cachedValue(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    console.warn('No se pudo consultar la caché del tema.');
    return null;
  }
}

export function bootThemeFromBackend(fetchTheme: () => Promise<ThemeConfig>): () => void {
  return loadBootTheme(fetchTheme, cachedValue(THEME_ACTIVE_CACHE_KEY));
}

function loadBootTheme(fetchTheme: () => Promise<ThemeConfig>, cacheAtBoot: string | null): () => void {
  if (cacheAtBoot) return () => {};
  let cancelled = false;
  fetchTheme()
    .then((theme) => {
      if (cancelled || !theme) return;
      if (cachedValue(THEME_ACTIVE_CACHE_KEY) !== cacheAtBoot) return;
      const mode = (theme.mode as ThemeMode) || 'light';
      applyThemeToCSS(theme, mode, accentKeyForTheme(theme));
    })
    .catch(() => {
      if (!cancelled) console.warn('No se pudo cargar el tema al iniciar.');
    });
  return () => {
    cancelled = true;
  };
}
