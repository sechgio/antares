import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import type { ThemeConfig } from '../types';
import {
  ACCENTS,
  DEFAULT_INTERFACE_FONT,
  DEFAULT_THEME,
  accentKeyForTheme,
  computeThemeVars,
  interfaceFontFor,
} from './themeApplier';

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function rootDeclarations(selector: string) {
  const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8');
  const values: Record<string, string> = {};
  postcss.parse(css).walkRules((rule) => {
    if (rule.selector !== selector) return;
    rule.walkDecls((decl) => {
      values[decl.prop] = decl.value;
    });
  });
  return values;
}

const MODES = ['dark', 'light'] as const;
const TEXT_TOKENS = [
  '--text-secondary',
  '--text-muted',
  '--accent-text',
  '--accent-red',
  '--accent-yellow',
  '--accent-green',
  '--accent-blue',
  '--accent-secondary',
];
const SURFACES = ['--bg-base', '--bg-surface', '--bg-elevated'];

describe('index.css mirrors the default theme', () => {
  it('declares the dark default palette exactly as computeThemeVars produces it', () => {
    const declared = rootDeclarations(':root');
    const { vars } = computeThemeVars(DEFAULT_THEME, 'dark', accentKeyForTheme(DEFAULT_THEME));
    for (const [name, value] of Object.entries(vars)) expect(declared[name], name).toBe(value);
  });

  it('declares the light default palette for html.theme-light', () => {
    expect.hasAssertions();
    const declared = rootDeclarations('html.theme-light');
    const dark = computeThemeVars(DEFAULT_THEME, 'dark', accentKeyForTheme(DEFAULT_THEME)).vars;
    const { vars } = computeThemeVars(DEFAULT_THEME, 'light', accentKeyForTheme(DEFAULT_THEME));
    for (const [name, value] of Object.entries(vars)) {
      if (value !== dark[name]) expect(declared[name], name).toBe(value);
    }
  });
});

describe('theme contrast floors (WCAG AA)', () => {
  const cases = MODES.flatMap((mode) =>
    [...ACCENTS.map((accent) => accent.key), 'custom'].map((key) => [mode, key] as const),
  );

  it.each(cases)('%s mode with accent %s keeps text tokens at 4.5:1 and controls at 3:1', (mode, key) => {
    const theme = key === 'custom' ? { ...DEFAULT_THEME, accent: '#84CC16', accent_key: 'custom' } : DEFAULT_THEME;
    const { vars } = computeThemeVars(theme as ThemeConfig, mode, key);
    for (const token of TEXT_TOKENS) {
      for (const surface of SURFACES) {
        expect(contrast(vars[token], vars[surface]), `${token} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast(vars['--border-control'], vars['--bg-surface'])).toBeGreaterThanOrEqual(3);
    expect(contrast(vars['--accent-primary'], vars['--bg-base'])).toBeGreaterThanOrEqual(3);
    expect(contrast(vars['--text-on-accent'], vars['--accent-primary'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars['--text-on-danger'], vars['--danger-fill'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars['--danger-fill'], vars['--bg-base'])).toBeGreaterThanOrEqual(3);
    expect(contrast(vars['--text-on-primary'], vars['--primary-fill'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars['--text-on-primary'], vars['--primary-fill-hover'])).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps muted text readable at the lowest contrast setting', () => {
    for (const mode of MODES) {
      const { vars } = computeThemeVars({ ...DEFAULT_THEME, contrast: '1' }, mode, 'azure');
      expect(contrast(vars['--text-muted'], vars['--bg-elevated'])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps secondary and muted text as distinct hierarchy levels', () => {
    for (const mode of MODES) {
      const { vars } = computeThemeVars(DEFAULT_THEME, mode, 'azure');
      expect(vars['--text-secondary']).not.toBe(vars['--text-muted']);
    }
  });

  it('keeps every light surface distinguishable, since bg-elevated doubles as hover fill', () => {
    const { vars } = computeThemeVars(DEFAULT_THEME, 'light', 'azure');
    expect(contrast(vars['--bg-elevated'], vars['--bg-surface'])).toBeGreaterThan(1.1);
    expect(contrast(vars['--bg-elevated'], vars['--bg-base'])).toBeGreaterThan(1.05);
    expect(contrast(vars['--bg-input'], vars['--bg-elevated'])).toBeGreaterThan(1.05);
  });
});

describe('default typography', () => {
  it('uses a 14px interface size unless the theme stores its own', () => {
    expect(computeThemeVars(DEFAULT_THEME, 'dark', 'azure').vars['--app-font-size']).toBe('14px');
    expect(computeThemeVars({ ...DEFAULT_THEME, interface_font_size: '13' }, 'dark', 'azure').vars['--app-font-size']).toBe('13px');
  });
});

describe('partial themes', () => {
  it('fills missing fields from the default theme instead of failing', () => {
    const partial = { bg: '#101010', fg: '#FAFAFA', accent: '#3B82F6' } as ThemeConfig;
    const { vars } = computeThemeVars(partial, 'dark', 'custom');
    expect(vars['--text-secondary']).toMatch(/^#[0-9A-F]{6}$/i);
    expect(vars['--accent-red']).toMatch(/^#[0-9A-F]{6}$/i);
  });
});

describe('persisted theme migrations', () => {
  it('maps legacy accent keys to the keys that name their real color', () => {
    expect(accentKeyForTheme({ ...DEFAULT_THEME, accent_key: 'violet' })).toBe('azure');
    expect(accentKeyForTheme({ ...DEFAULT_THEME, accent_key: 'blue' })).toBe('graphite');
  });

  it('upgrades the legacy system-font default to Inter but keeps user fonts', () => {
    expect(interfaceFontFor('-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif')).toBe(DEFAULT_INTERFACE_FONT);
    expect(interfaceFontFor('')).toBe(DEFAULT_INTERFACE_FONT);
    expect(interfaceFontFor('Georgia, serif')).toBe('Georgia, serif');
  });
});
