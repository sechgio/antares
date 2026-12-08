import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThemeConfig } from '../types';
import {
  DEFAULT_THEME,
  THEME_ACTIVE_CACHE_KEY,
  THEME_CSS_CACHE_KEY,
  THEME_DENSITY_CACHE_KEY,
  THEME_MODE_CACHE_KEY,
  applyThemeToCSS,
  applyThemeWithCrossfade,
  bootThemeFromBackend,
  restoreCachedTheme,
} from './themeApplier';

const backendTheme: ThemeConfig = {
  name: 'Vanta Black',
  bg: '#000000',
  bg_secondary: '#0A0A0A',
  fg: '#FFFFFF',
  fg_muted: '#A0A0A0',
  fg_secondary: '#CCCCCC',
  fg_tertiary: '#888888',
  accent: '#00FF88',
  accent_light: '#66FFBB',
  accent_hover: '#00CC6E',
  accent_dark: '#009955',
  border: '#222222',
  blue_hover: '#00FF88',
  error: '#FF4444',
  warning: '#FFAA00',
  success: '#22C55E',
  orange: '#66FFBB',
  mode: 'dark',
  accent_key: 'custom',
  language: 'es',
  pointer_cursors: 'true',
  sidebar_translucent: 'false',
};

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme-mode');
  document.documentElement.removeAttribute('data-theme-density');
  document.documentElement.removeAttribute('data-pointer-cursors');
  document.documentElement.removeAttribute('data-sidebar-translucent');
  document.documentElement.style.cssText = '';
});

describe('restoreCachedTheme', () => {
  it('restores pointer/sidebar flags from the active cache on boot', () => {
    localStorage.setItem(THEME_CSS_CACHE_KEY, JSON.stringify({ '--accent-primary': '#00FF88' }));
    localStorage.setItem(THEME_MODE_CACHE_KEY, 'dark');
    localStorage.setItem(THEME_DENSITY_CACHE_KEY, 'compact');
    localStorage.setItem(THEME_ACTIVE_CACHE_KEY, JSON.stringify(backendTheme));

    restoreCachedTheme();

    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('#00FF88');
    expect(document.documentElement.dataset.themeMode).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.themeDensity).toBe('compact');
    expect(document.documentElement.dataset.pointerCursors).toBe('true');
    expect(document.documentElement.dataset.sidebarTranslucent).toBe('false');
  });

  it('does nothing when no css cache exists', () => {
    restoreCachedTheme();
    expect(document.documentElement.dataset.themeMode).toBeUndefined();
    expect(document.documentElement.dataset.pointerCursors).toBeUndefined();
  });

  it('survives a corrupt css cache', () => {
    localStorage.setItem(THEME_CSS_CACHE_KEY, '{not json');
    expect(() => restoreCachedTheme()).not.toThrow();
  });
});

describe('bootThemeFromBackend', () => {
  it('applies the backend theme as authority over the cached css', async () => {
    localStorage.setItem(THEME_CSS_CACHE_KEY, JSON.stringify({ '--accent-primary': '#FF0000' }));
    restoreCachedTheme();
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('#FF0000');

    const cancel = bootThemeFromBackend(async () => backendTheme);
    await vi.waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('#00FF88');
    });

    const cached = JSON.parse(localStorage.getItem(THEME_CSS_CACHE_KEY) || '{}') as Record<string, string>;
    expect(cached['--accent-primary']).toBe('#00FF88');
    expect(localStorage.getItem(THEME_ACTIVE_CACHE_KEY)).toContain('"mode":"dark"');
    cancel();
  });

  it('keeps the cached theme when the backend fetch fails', async () => {
    localStorage.setItem(THEME_CSS_CACHE_KEY, JSON.stringify({ '--accent-primary': '#FF0000' }));
    restoreCachedTheme();

    const cancel = bootThemeFromBackend(async () => {
      throw new Error('IPC down');
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('#FF0000');
    cancel();
  });

  it('does not apply after cancel', async () => {
    let resolveFetch: (t: ThemeConfig) => void = () => {};
    const cancel = bootThemeFromBackend(
      () => new Promise<ThemeConfig>((resolve) => { resolveFetch = resolve; }),
    );
    cancel();
    resolveFetch(backendTheme);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('');
  });

  it('does not overwrite a theme edited while the fetch was in flight', async () => {
    let resolveFetch: (t: ThemeConfig) => void = () => {};
    const cancel = bootThemeFromBackend(
      () => new Promise<ThemeConfig>((resolve) => { resolveFetch = resolve; }),
    );
    localStorage.setItem(THEME_ACTIVE_CACHE_KEY, JSON.stringify({ ...backendTheme, accent: '#123456' }));
    resolveFetch(backendTheme);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('');
    cancel();
  });

  it('keeps the active cached theme over an older backend theme', async () => {
    applyThemeToCSS(backendTheme, 'dark', 'custom');
    const cachedVars = localStorage.getItem(THEME_CSS_CACHE_KEY);
    const fetchTheme = vi.fn(async () => ({ ...backendTheme, bg: '#F6F7FB', mode: undefined }));

    const cancel = bootThemeFromBackend(fetchTheme);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchTheme).not.toHaveBeenCalled();
    expect(localStorage.getItem(THEME_CSS_CACHE_KEY)).toBe(cachedVars);
    expect(document.documentElement.dataset.themeMode).toBe('dark');
    cancel();
  });
});

describe('color-scheme', () => {
  it('follows the app theme instead of the OS', () => {
    applyThemeToCSS(backendTheme, 'dark', 'custom');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    applyThemeToCSS(backendTheme, 'light', 'custom');
    expect(document.documentElement.style.colorScheme).toBe('light');

    document.documentElement.style.colorScheme = '';
    restoreCachedTheme();
    expect(document.documentElement.style.colorScheme).toBe('light');
  });
});

describe('applyThemeToCSS', () => {
  it('paints the native window with the theme base color', () => {
    const api = window.electronAPI!;
    const setWindowBackground = vi.fn(async () => ({}));
    api.setWindowBackground = setWindowBackground;
    try {
      applyThemeToCSS(backendTheme, 'dark', 'custom');
      expect(setWindowBackground).toHaveBeenLastCalledWith(
        document.documentElement.style.getPropertyValue('--bg-base').toUpperCase(),
      );
      expect(setWindowBackground).toHaveBeenLastCalledWith(expect.stringMatching(/^#[0-9A-F]{6}$/));
    } finally {
      delete api.setWindowBackground;
    }
  });

  it('persists the composed theme into all caches', () => {
    applyThemeToCSS(backendTheme, 'dark', 'custom');

    expect(document.documentElement.dataset.themeMode).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.pointerCursors).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--app-contrast')).toBe('60');
    expect(localStorage.getItem(THEME_MODE_CACHE_KEY)).toBe('dark');
    expect(localStorage.getItem(THEME_DENSITY_CACHE_KEY)).toBeTruthy();
    expect(localStorage.getItem(THEME_ACTIVE_CACHE_KEY)).toContain('Vanta Black');
  });

  it('applies appearance preferences to the live DOM contract', () => {
    applyThemeToCSS(
      {
        ...backendTheme,
        contrast: '100',
        density: 'compact',
        sidebar_translucent: 'true',
      },
      'dark',
      'custom',
    );

    expect(document.documentElement.style.getPropertyValue('--app-contrast')).toBe('100');
    expect(document.documentElement.style.getPropertyValue('--app-density-scale')).toBe('0.88');
    expect(document.documentElement.style.getPropertyValue('--text-secondary')).toBe('#FFFFFF');
    expect(document.documentElement.dataset.themeDensity).toBe('compact');
    expect(document.documentElement.dataset.sidebarTranslucent).toBe('true');
    expect(localStorage.getItem(THEME_DENSITY_CACHE_KEY)).toBe('compact');
  });

  it('deepens a low-contrast accent in CSS without persisting it', () => {
    applyThemeToCSS({ ...backendTheme, accent: '#84CC16' }, 'light', 'custom');

    expect(document.documentElement.style.getPropertyValue('--accent-primary')).not.toBe('#84CC16');
    expect(JSON.parse(localStorage.getItem(THEME_ACTIVE_CACHE_KEY) || '{}').accent).toBe('#84CC16');
  });

  it.each([
    [true, 'dark'],
    [false, 'light'],
  ])('follows the OS color scheme in system mode (prefers dark: %s)', (prefersDark, expected) => {
    const matchMedia = vi.fn((query: string) => ({
      matches: query === '(prefers-color-scheme: dark)' && prefersDark,
    }));
    vi.stubGlobal('matchMedia', matchMedia);
    try {
      applyThemeToCSS(backendTheme, 'system', 'custom');
    } finally {
      vi.unstubAllGlobals();
    }

    expect(document.documentElement.dataset.theme).toBe(expected);
  });

  it('marks a light custom theme for legacy module selectors', () => {
    applyThemeToCSS({ ...backendTheme, bg: '#FFFFFF', bg_secondary: '#F8FAFC' }, 'dark', 'custom');

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.classList.contains('theme-light')).toBe(true);
    expect(document.documentElement.classList.contains('theme-dark')).toBe(false);
  });
});

describe('applyThemeWithCrossfade', () => {
  const root = document.documentElement;
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };

  function stubReducedMotion(reduce: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce') }));
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
    delete doc.startViewTransition;
  });

  it('crossfades the swap and suppresses per-element transitions while applying', () => {
    stubReducedMotion(false);
    const startViewTransition = vi.fn((cb: () => void) => cb());
    doc.startViewTransition = startViewTransition;
    let switchingDuringApply = false;

    applyThemeWithCrossfade(() => { switchingDuringApply = root.classList.contains('theme-switching'); });

    expect(startViewTransition).toHaveBeenCalledTimes(1);
    expect(switchingDuringApply).toBe(true);
    expect(root.classList.contains('theme-switching')).toBe(false);
  });

  it('applies instantly without a view transition under reduced motion', () => {
    stubReducedMotion(true);
    const startViewTransition = vi.fn();
    doc.startViewTransition = startViewTransition;
    const apply = vi.fn();

    applyThemeWithCrossfade(apply);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(startViewTransition).not.toHaveBeenCalled();
  });

  it('still applies when the browser lacks view transitions', () => {
    stubReducedMotion(false);
    const apply = vi.fn();

    applyThemeWithCrossfade(apply);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(root.classList.contains('theme-switching')).toBe(false);
  });
});

describe('DEFAULT_THEME', () => {
  it('matches the canonical Neutro identity and defines all required theme tokens', () => {
    expect(DEFAULT_THEME.name).toBe('Neutro');
    expect(DEFAULT_THEME.bg).toBe('#121212');
    expect(DEFAULT_THEME.bg_secondary).toBe('#161616');
    expect(DEFAULT_THEME.fg).toBe('#F5F5F5');
    expect(DEFAULT_THEME.accent).toBe('#116DD2');
    expect(DEFAULT_THEME.border).toBe('#2C2C2C');
    expect(DEFAULT_THEME.error).toBe('#E72E3B');
    expect(DEFAULT_THEME.warning).toBe('#F59312');
    expect(DEFAULT_THEME.success).toBe('#14C16F');
  });
});
