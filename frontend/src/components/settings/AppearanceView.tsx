import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../../i18n';
import {
  Check,
  ChevronDown,
  Copy,
  FileDown,
  FolderOpen,
  Laptop,
  Monitor,
  Moon,
  RotateCcw,
  Save,
  Sun,
  Type,
  Upload,
} from 'lucide-react';
import { api } from '../../api';
import { ThemeConfig } from '../../types';
import Toggle from '../ui/Toggle';
import { useToast } from '../../hooks/useToast';

import {
  ACCENTS,
  CUSTOM_ACCENT_KEY,
  DEFAULT_THEME,
  DEFAULT_THEME_DENSITY,
  accentKeyForTheme,
  codeFontFor,
  interfaceFontFor,
  applyThemeToCSS,
  composeTheme,
  composeThemePreferences,
  hasCachedThemeCSS,
  normalizeThemeDensity,
  normalizeHexColor,
  readCachedActiveTheme,
  shadeHex,
  type ThemeDensity,
  type ThemeMode,
} from '../../utils/themeApplier';
import Button from '@/components/ui/Button';
import { errorMessage } from '@/utils/errors';

type EditableColor = {
  key: keyof ThemeConfig;
  label: string;
};

type ModeOption = {
  key: ThemeMode;
  label: string;
  icon: typeof Moon;
};

const MODE_OPTIONS: ModeOption[] = [
  { key: 'light', label: 'Claro', icon: Sun },
  { key: 'dark', label: 'Oscuro', icon: Moon },
  { key: 'system', label: 'Sistema', icon: Monitor },
];

const DENSITY_OPTIONS: { key: ThemeDensity; label: string }[] = [
  { key: 'compact', label: 'Compacta' },
  { key: 'comfortable', label: 'Cómoda' },
  { key: 'spacious', label: 'Amplia' },
];

const EDITABLE_COLORS: EditableColor[] = [
  { key: 'accent', label: 'Acento' },
  { key: 'bg', label: 'Fondo' },
  { key: 'fg', label: 'Color de primer plano' },
];

function displayPresetName(name?: string) {
  return name === 'Precision Linear' || !name ? 'Codex' : name;
}

function toStoredBool(value?: string, fallback = false) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

type ThemeStateFallbacks = {
  mode: ThemeMode;
  accentFallback?: string;
  pointerCursors?: boolean;
  sidebarTranslucent?: boolean;
  contrast: number;
  density?: string;
  interfaceFontSize: number;
  codeFontSize: number;
};

function themeStateFrom(nextTheme: ThemeConfig, fallbacks: ThemeStateFallbacks) {
  return {
    nextMode: (nextTheme.mode as ThemeMode) || fallbacks.mode,
    nextAccent: accentKeyForTheme(nextTheme, fallbacks.accentFallback),
    pointerCursors: toStoredBool(nextTheme.pointer_cursors, fallbacks.pointerCursors),
    sidebarTranslucent: toStoredBool(nextTheme.sidebar_translucent, fallbacks.sidebarTranslucent),
    contrast: Number(nextTheme.contrast || fallbacks.contrast),
    density: normalizeThemeDensity(nextTheme.density || fallbacks.density),
    interfaceFontSize: Number(nextTheme.interface_font_size || fallbacks.interfaceFontSize),
    codeFontSize: Number(nextTheme.code_font_size || fallbacks.codeFontSize),
  };
}

function SettingRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-[40px] grid-cols-[minmax(0,1fr)_minmax(120px,190px)] items-center gap-4 border-t border-[var(--border-subtle)] px-4 py-2.5 first:border-t-0 sm:grid-cols-[minmax(0,1fr)_160px]">
      <div className="min-w-0">
        <div className="text-sm font-semibold leading-snug text-[var(--text-primary)]">{label}</div>
        {hint && <div className="mt-0.5 text-xs leading-normal text-[var(--text-secondary)]">{hint}</div>}
      </div>
      <div className="flex min-w-0 justify-end">{children}</div>
    </div>
  );
}

export default function AppearanceView() {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const presetListRef = useRef<HTMLDivElement | null>(null);
  const [theme, setTheme] = useState<ThemeConfig | null>(null);
  const [presets, setPresets] = useState<string[]>([]);
  const [mode, setMode] = useState<ThemeMode>('light');
  const [accent, setAccent] = useState(CUSTOM_ACCENT_KEY);
  const [presetOpen, setPresetOpen] = useState(false);
  const [pointerCursors, setPointerCursors] = useState(false);
  const [sidebarTranslucent, setSidebarTranslucent] = useState(false);
  const [contrast, setContrast] = useState(60);
  const [density, setDensity] = useState<ThemeDensity>(DEFAULT_THEME_DENSITY);
  const [interfaceFontSize, setInterfaceFontSize] = useState(13);
  const [codeFontSize, setCodeFontSize] = useState(12);

  const commitThemeState = useCallback((nextTheme: ThemeConfig, fallbacks: ThemeStateFallbacks) => {
    const state = themeStateFrom(nextTheme, fallbacks);
    setTheme(nextTheme);
    setMode(state.nextMode);
    setAccent(state.nextAccent);
    setPointerCursors(state.pointerCursors);
    setSidebarTranslucent(state.sidebarTranslucent);
    setContrast(state.contrast);
    setDensity(state.density);
    setInterfaceFontSize(state.interfaceFontSize);
    setCodeFontSize(state.codeFontSize);
    return state;
  }, []);

  const refresh = useCallback(async () => {
    const cachedTheme = readCachedActiveTheme();
    let backendTheme: ThemeConfig | null = null;
    try {
      backendTheme = await api.getTheme();
    } catch {
    }

    const initialTheme = cachedTheme || backendTheme || DEFAULT_THEME;
    const { nextMode, nextAccent } = commitThemeState(initialTheme, {
      mode: 'light',
      contrast: 60,
      interfaceFontSize: 13,
      codeFontSize: 12,
    });

    if (cachedTheme || !hasCachedThemeCSS()) {
      applyThemeToCSS(initialTheme, nextMode, nextAccent);
    }

    try {
      const presetResponse = await api.getPresets();
      setPresets(presetResponse.presets || []);
    } catch {
      setPresets([]);
    }
  }, [commitThemeState]);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (!presetOpen) return;
    const list = presetListRef.current;
    const selected = list?.querySelector<HTMLElement>('[data-selected="true"]');
    if (list && selected) {
      list.scrollTop = Math.max(0, selected.offsetTop - (list.clientHeight - selected.clientHeight) / 2);
    }
  }, [presetOpen]);

  const visibleTheme = useMemo(() => {
    if (!theme) return null;
    return composeTheme(theme, mode, accent);
  }, [theme, mode, accent]);

  const patchTheme = (patch: Partial<ThemeConfig>) => {
    if (!theme) return;
    const nextTheme = { ...theme, ...patch } as ThemeConfig;
    setTheme(nextTheme);
    applyThemeToCSS(nextTheme, mode, patch.accent_key || accent);
  };

  const updateMode = (value: ThemeMode) => {
    setMode(value);
    if (theme) applyThemeToCSS(theme, value, accent);
  };

  const updateThemeColor = (key: keyof ThemeConfig, value: string) => {
    const normalized = normalizeHexColor(value);
    if (!theme || !normalized) return;
    const nextAccent = key === 'accent' ? CUSTOM_ACCENT_KEY : accent;
    const nextTheme = {
      ...theme,
      [key]: normalized,
      ...(key === 'accent'
        ? {
            accent_key: CUSTOM_ACCENT_KEY,
            orange: normalized,
            accent_light: shadeHex(normalized, 0.35),
            accent_hover: shadeHex(normalized, -0.15),
            accent_dark: shadeHex(normalized, -0.35),
          }
        : {}),
    } as ThemeConfig;
    setTheme(nextTheme);
    setAccent(nextAccent);
    applyThemeToCSS(nextTheme, mode, nextAccent);
  };

  const updateBool = (key: 'pointer_cursors' | 'sidebar_translucent', value: boolean) => {
    if (key === 'pointer_cursors') setPointerCursors(value);
    if (key === 'sidebar_translucent') setSidebarTranslucent(value);
    patchTheme({ [key]: String(value) } as Partial<ThemeConfig>);
  };

  const updateNumber = (key: 'contrast' | 'interface_font_size' | 'code_font_size', value: number) => {
    const normalized = Number.isFinite(value) ? value : 0;
    if (key === 'contrast') setContrast(normalized);
    if (key === 'interface_font_size') setInterfaceFontSize(normalized);
    if (key === 'code_font_size') setCodeFontSize(normalized);
    patchTheme({ [key]: String(normalized) } as Partial<ThemeConfig>);
  };

  const updateDensity = (value: ThemeDensity) => {
    setDensity(value);
    patchTheme({ density: value });
  };

  const buildThemePayload = (): ThemeConfig => {
    const base = theme || ({} as ThemeConfig);
    return {
      ...composeThemePreferences(base, mode, accent),
      pointer_cursors: String(pointerCursors),
      sidebar_translucent: String(sidebarTranslucent),
      contrast: String(contrast),
      density,
      interface_font_size: String(interfaceFontSize),
      code_font_size: String(codeFontSize),
      interface_font: interfaceFontFor(base.interface_font),
      code_font: codeFontFor(base.code_font),
    };
  };

  const save = async () => {
    try {
      const payload = buildThemePayload();
      const savedTheme = await api.saveTheme(payload);
      setTheme(savedTheme);
      applyThemeToCSS(savedTheme, mode, accent);
      addToast({ message: t('appearance.savedAlert', { defaultValue: 'Tema guardado' }), type: 'success' });
    } catch {
      addToast({ message: t('appearance.saveError', { defaultValue: 'No se pudo guardar el tema' }), type: 'error' });
    }
  };

  const reset = async () => {
    try {
      const resetTheme = await api.resetTheme();
      const { nextMode, nextAccent } = commitThemeState(resetTheme, {
        mode: 'light',
        contrast: 60,
        interfaceFontSize: 13,
        codeFontSize: 12,
      });
      applyThemeToCSS(resetTheme, nextMode, nextAccent);

      addToast({ message: t('appearance.resetAlert', { defaultValue: 'Tema restaurado' }), type: 'success' });
    } catch {
      addToast({ message: t('appearance.resetError', { defaultValue: 'No se pudo restaurar el tema' }), type: 'error' });
    }
  };

  const applyPreset = async (name: string) => {
    const presetTheme = await api.applyPreset(name);
    const { nextMode, nextAccent } = commitThemeState(presetTheme, {
      mode,
      accentFallback: accent,
      pointerCursors,
      sidebarTranslucent,
      contrast,
      density,
      interfaceFontSize,
      codeFontSize,
    });
    setPresetOpen(false);
    applyThemeToCSS(presetTheme, nextMode, nextAccent);
    addToast({
      message: t('appearance.presetApplied', {
        name: displayPresetName(name),
        defaultValue: 'Estilo "{{name}}" aplicado',
      }),
      type: 'success',
    });
  };

  const applyImportedTheme = (importedTheme: ThemeConfig) => {
    const { nextMode, nextAccent } = commitThemeState(importedTheme, {
      mode,
      accentFallback: accent,
      pointerCursors,
      sidebarTranslucent,
      contrast,
      density,
      interfaceFontSize,
      codeFontSize,
    });
    applyThemeToCSS(importedTheme, nextMode, nextAccent);
  };

  const importTheme = async (file?: File) => {
    if (!file) return;
    try {
      const imported = JSON.parse(await file.text()) as ThemeConfig;
      if (!imported || typeof imported !== 'object' || !imported.bg || !imported.fg || !imported.accent) {
        throw new Error('Invalid theme');
      }
      applyImportedTheme(imported);
      addToast({ message: t('appearance.imported', { defaultValue: 'Tema importado' }), type: 'success' });
    } catch {
      addToast({ message: t('appearance.importError', { defaultValue: 'No se pudo importar el tema' }), type: 'error' });
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const [isExportingDiagnostics, setIsExportingDiagnostics] = useState(false);

  const handleOpenLogsFolder = async () => {
    try {
      await api.logsOpenFolder();
    } catch (err: unknown) {
      addToast({
        message: errorMessage(err, 'No se pudo abrir la carpeta de registros'),
        type: 'error',
      });
    }
  };

  const handleExportDiagnostics = async () => {
    try {
      setIsExportingDiagnostics(true);
      const res = await api.diagnosticsExport();
      if (res?.exported) {
        addToast({
          message: 'Diagnóstico exportado correctamente',
          type: 'success',
        });
      }
    } catch (err: unknown) {
      addToast({
        message: errorMessage(err, 'No se pudo exportar el diagnóstico'),
        type: 'error',
      });
    } finally {
      setIsExportingDiagnostics(false);
    }
  };

  const copyTheme = async () => {
    try {
      await navigator.clipboard?.writeText(JSON.stringify(buildThemePayload(), null, 2));
      addToast({ message: t('appearance.copied', { defaultValue: 'Tema copiado' }), type: 'success' });
    } catch {
      addToast({ message: t('appearance.copyError', { defaultValue: 'No se pudo copiar el tema' }), type: 'error' });
    }
  };

  if (!theme || !visibleTheme) {
    return (
      <div className="flex h-full items-center justify-center text-[var(--text-muted)] animate-fade-in">
        {t('appearance.loading', { defaultValue: 'Cargando...' })}
      </div>
    );
  }

  return (
    <div data-testid="appearance-view" className="h-full min-h-0 w-full overflow-auto bg-[var(--bg-base)] px-6 py-5 text-[var(--text-primary)]">
      <div data-testid="appearance-workspace" className="mx-auto min-h-0 w-full max-w-[880px]">
        <section className="overflow-visible rounded-lg border border-[var(--border-medium)] bg-[var(--bg-surface)]">
          <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">Tema</div>
              <div className="mt-1 text-sm text-[var(--text-secondary)]">Usa claro, oscuro o el tema del sistema</div>
            </div>
            <div className="inline-flex items-center rounded-full bg-[var(--bg-elevated)] p-0.5">
              {MODE_OPTIONS.map((option) => {
                const Icon = option.icon;
                const active = mode === option.key;
                return (
                  <Button variant="none" size="none"
                    key={option.key}
                    onClick={() => updateMode(option.key)}
                    aria-pressed={active}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition-colors ${
                      active ? 'bg-[var(--bg-input)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon size={14} />
                    {option.label}
                  </Button>
                );
              })}
            </div>
          </div>

          <div className="grid overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-base)] sm:grid-cols-2">
            <div className="border-b border-[var(--border-subtle)] sm:border-b-0 sm:border-r">
              <div className="grid grid-cols-[34px_1fr] font-mono text-xs leading-relaxed">
                {[1, 2, 3, 4, 5].map((line) => (
                  <div key={`left-${line}`} className={`px-2 text-right ${line > 1 && line < 5 ? 'bg-accent-red/10 text-accent-red' : 'text-[var(--text-muted)]'}`}>{line}</div>
                ))}
                <code className="col-start-2 row-start-1 whitespace-pre px-3 text-[var(--accent-text)]">const <span className="text-accent-yellow">themePreview</span>: <span className="text-accent-blue">ThemeConfig</span> = {'{'}</code>
                <code className="col-start-2 row-start-2 whitespace-pre bg-accent-red/10 px-3 text-accent-yellow">  surface: <span className="text-accent-green">"sidebar"</span>,</code>
                <code className="col-start-2 row-start-3 whitespace-pre bg-accent-red/10 px-3 text-accent-yellow">  accent: <span className="text-accent-green">"{visibleTheme.accent}"</span>,</code>
                <code className="col-start-2 row-start-4 whitespace-pre bg-accent-red/10 px-3 text-accent-yellow">  contrast: <span className="text-accent-secondary">{Math.max(1, Math.round(contrast * 0.7))}</span>,</code>
                <code className="col-start-2 row-start-5 whitespace-pre px-3 text-[var(--text-primary)]">{'};'}</code>
              </div>
            </div>
            <div>
              <div className="grid grid-cols-[34px_1fr] font-mono text-xs leading-relaxed">
                {[1, 2, 3, 4, 5].map((line) => (
                  <div key={`right-${line}`} className={`px-2 text-right ${line > 1 && line < 5 ? 'bg-accent-green/10 text-accent-green' : 'text-[var(--text-muted)]'}`}>{line}</div>
                ))}
                <code className="col-start-2 row-start-1 whitespace-pre px-3 text-[var(--accent-text)]">const <span className="text-accent-yellow">themePreview</span>: <span className="text-accent-blue">ThemeConfig</span> = {'{'}</code>
                <code className="col-start-2 row-start-2 whitespace-pre bg-accent-green/10 px-3 text-accent-yellow">  surface: <span className="text-accent-green">"sidebar-elevated"</span>,</code>
                <code className="col-start-2 row-start-3 whitespace-pre bg-accent-green/10 px-3 text-accent-yellow">  accent: <span className="text-accent-green">"{visibleTheme.accent_light}"</span>,</code>
                <code className="col-start-2 row-start-4 whitespace-pre bg-accent-green/10 px-3 text-accent-yellow">  contrast: <span className="text-accent-secondary">{contrast}</span>,</code>
                <code className="col-start-2 row-start-5 whitespace-pre px-3 text-[var(--text-primary)]">{'};'}</code>
              </div>
            </div>
          </div>

          <div className="m-1 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)]">
            <div className="flex min-h-[43px] flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-2">
              <div className="mr-auto text-sm font-semibold text-[var(--text-secondary)]">Tema oscuro</div>
              <input
                ref={importInputRef}
                aria-label="Importar tema"
                type="file"
                accept="application/json,.json"
                onChange={(event) => importTheme(event.target.files?.[0])}
                className="sr-only"
              />
              <Button variant="none" size="none" onClick={() => importInputRef.current?.click()} className="inline-flex items-center gap-1.5 px-2 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <Upload size={14} />
                Importar
              </Button>
              <Button variant="none" size="none" onClick={copyTheme} className="inline-flex items-center gap-1.5 px-2 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <Copy size={14} />
                Copiar tema
              </Button>
              <div className="relative min-w-[240px] flex-1 sm:flex-none">
                <Button variant="none" size="none"
                  onClick={() => setPresetOpen((value) => !value)}
                  className="flex h-8 w-full items-center gap-2 rounded-lg bg-[var(--bg-input)] px-3 text-left text-sm font-medium text-[var(--text-primary)]"
                >
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-[var(--text-primary)] text-2xs font-semibold text-[var(--bg-base)]">
                    <Type size={12} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{displayPresetName(theme.name)}</span>
                  <ChevronDown size={16} className={`text-[var(--text-secondary)] transition-transform ${presetOpen ? 'rotate-180' : ''}`} />
                </Button>
                {presetOpen && (
                  <div ref={presetListRef} className="dropdown-in absolute right-0 z-20 mt-1 max-h-[320px] w-full overflow-auto rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] p-1 shadow-lg">
                    {presets.map((name) => {
                      const active = theme.name === name;
                      return (
                        <Button variant="none" size="none"
                          key={name}
                          data-selected={active ? 'true' : 'false'}
                          onClick={() => applyPreset(name)}
                          className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors ${
                            active ? 'bg-[var(--bg-input)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-[var(--border-medium)] text-2xs font-semibold" style={{ color: active ? visibleTheme.accent : undefined }}>
                            Aa
                          </span>
                          <span className="min-w-0 flex-1 truncate">{displayPresetName(name)}</span>
                          {active && <Check size={14} />}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {EDITABLE_COLORS.map((item) => {
              const value = visibleTheme[item.key] || '#000000';
              return (
                <SettingRow key={item.key} label={item.label}>
                  <label className="flex h-7 w-full max-w-[160px] items-center gap-2 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-base)] px-2">
                    <input
                      aria-label={item.label}
                      type="color"
                      value={value}
                      onChange={(event) => updateThemeColor(item.key, event.target.value)}
                      className="h-4 w-4 shrink-0 cursor-pointer rounded-full border-0 bg-transparent p-0"
                    />
                    <input
                      type="text"
                      value={value}
                      onChange={(event) => updateThemeColor(item.key, event.target.value)}
                      className="min-w-0 flex-1 bg-transparent font-mono text-xs font-semibold text-[var(--text-primary)] outline-none"
                    />
                  </label>
                </SettingRow>
              );
            })}

            <div className="flex min-h-[36px] items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-4 py-2">
              <div className="text-sm font-semibold leading-snug text-[var(--text-primary)]">Acentos rapidos</div>
              <div className="flex flex-nowrap items-center justify-end gap-1">
                {ACCENTS.map((item) => {
                  const isActive = accent === item.key;
                  return (
                    <Button variant="none" size="none"
                      key={item.key}
                      onClick={() => {
                        setAccent(item.key);
                        const nextTheme = {
                          ...theme,
                          accent: item.color,
                          accent_key: item.key,
                          accent_light: item.light,
                          accent_hover: item.hover,
                          accent_dark: item.dark,
                          orange: item.light,
                        } as ThemeConfig;
                        setTheme(nextTheme);
                        applyThemeToCSS(nextTheme, mode, item.key);
                      }}
                      aria-label={`Acento ${item.label}`}
                      aria-pressed={isActive}
                      className={`h-4 w-4 shrink-0 rounded-full border transition-[border-color,transform] duration-150 ease-[var(--ease-out)] ${
                        isActive ? 'border-[var(--text-primary)] scale-110' : 'border-transparent hover:border-[var(--text-secondary)]'
                      }`}
                      style={{ backgroundColor: item.color }}
                      title={item.label}
                    />
                  );
                })}
              </div>
            </div>

            <SettingRow label="Fuente de la interfaz">
              <input
                value={interfaceFontFor(theme.interface_font)}
                onChange={(event) => patchTheme({ interface_font: event.target.value } as Partial<ThemeConfig>)}
                className="h-7 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-base)] px-2 text-xs text-[var(--text-secondary)] outline-none focus:border-[var(--accent-primary)]"
              />
            </SettingRow>
            <SettingRow label="Fuente de codigo">
              <input
                value={codeFontFor(theme.code_font)}
                onChange={(event) => patchTheme({ code_font: event.target.value } as Partial<ThemeConfig>)}
                className="h-7 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-base)] px-2 font-mono text-xs text-[var(--text-secondary)] outline-none focus:border-[var(--accent-primary)]"
              />
            </SettingRow>
            <SettingRow label="Barra lateral translucida">
              <Toggle
                checked={sidebarTranslucent}
                onChange={(value) => updateBool('sidebar_translucent', value)}
                aria-label="Barra lateral translúcida"
              />
            </SettingRow>
            <SettingRow label="Contraste">
              <div className="flex w-full items-center gap-3">
                <input
                  aria-label="Contraste"
                  type="range"
                  min={1}
                  max={100}
                  value={contrast}
                  onChange={(event) => updateNumber('contrast', Number(event.target.value))}
                  className="min-w-0 flex-1 accent-[var(--accent-primary)]"
                />
                <span className="w-7 text-right text-sm font-medium text-[var(--text-primary)]">{contrast}</span>
              </div>
            </SettingRow>
            <SettingRow label="Densidad de la interfaz" hint="Ajusta el espacio de controles y tarjetas">
              <div className="inline-flex w-full rounded-lg bg-[var(--bg-base)] p-0.5" role="group" aria-label="Densidad de la interfaz">
                {DENSITY_OPTIONS.map((option) => {
                  const active = density === option.key;
                  return (
                    <Button variant="none" size="none"
                      key={option.key}
                      aria-label={`Densidad ${option.label.toLowerCase()}`}
                      aria-pressed={active}
                      onClick={() => updateDensity(option.key)}
                      className={`min-w-0 flex-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-[var(--bg-input)] text-[var(--text-primary)] shadow-sm'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {option.label}
                    </Button>
                  );
                })}
              </div>
            </SettingRow>
          </div>

          <SettingRow label="Usar cursores de puntero" hint="Cambia el cursor a un puntero al pasar sobre elementos interactivos">
            <Toggle
              checked={pointerCursors}
              onChange={(value) => updateBool('pointer_cursors', value)}
              aria-label="Usar cursores de puntero"
            />
          </SettingRow>
          <SettingRow label="Tamano de fuente de la interfaz" hint="Ajusta el tamano base usado para la interfaz de HidroConvert">
            <div className="flex items-center gap-2">
              <input
                aria-label="Tamano de fuente de la interfaz"
                type="number"
                min={10}
                max={18}
                value={interfaceFontSize}
                onChange={(event) => updateNumber('interface_font_size', Number(event.target.value))}
                className="h-7 w-16 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-2 text-center text-sm font-semibold text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
              />
              <span className="text-xs text-[var(--text-secondary)]">px</span>
            </div>
          </SettingRow>
          <SettingRow label="Tamano de fuente del codigo" hint="Ajusta el tamano base usado para el codigo en chats y diffs">
            <div className="flex items-center gap-2">
              <input
                aria-label="Tamano de fuente del codigo"
                type="number"
                min={10}
                max={18}
                value={codeFontSize}
                onChange={(event) => updateNumber('code_font_size', Number(event.target.value))}
                className="h-7 w-16 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-2 text-center text-sm font-semibold text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
              />
              <span className="text-xs text-[var(--text-secondary)]">px</span>
            </div>
          </SettingRow>
        </section>

        <section className="mt-3 overflow-visible rounded-lg border border-[var(--border-medium)] bg-[var(--bg-surface)]">
          <div className="border-b border-[var(--border-subtle)] px-3 py-3">
            <div className="text-sm font-semibold text-[var(--text-primary)]">Soporte y Diagnóstico</div>
            <div className="mt-1 text-sm text-[var(--text-secondary)]">
              Accede a los archivos de registro o genera un informe técnico para resolución de incidencias
            </div>
          </div>
          <SettingRow
            label="Registros de la aplicación"
            hint="Abre la carpeta local que contiene los registros de eventos e incidentes"
          >
            <Button variant="none" size="none"
              onClick={handleOpenLogsFolder}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-3 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-input)]"
            >
              <FolderOpen size={14} className="text-[var(--text-secondary)]" />
              Abrir carpeta
            </Button>
          </SettingRow>
          <SettingRow
            label="Exportar diagnóstico"
            hint="Genera un archivo JSON con métricas del sistema, estado del backend y registros recientes"
          >
            <Button variant="none" size="none"
              onClick={handleExportDiagnostics}
              disabled={isExportingDiagnostics}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-3 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-input)] disabled:opacity-50"
              pending={isExportingDiagnostics}
              pendingLabel={<><FileDown size={14} className="text-[var(--text-secondary)]" />Exportando...</>}
            >
              <FileDown size={14} className="text-[var(--text-secondary)]" />
              Exportar diagnóstico
            </Button>
          </SettingRow>
        </section>

        <div className="mt-3 flex justify-end gap-2">
          <Button variant="none" size="none" onClick={reset} className="inline-flex h-8 items-center gap-2 rounded-lg px-3 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]">
            <RotateCcw size={14} />
            Restaurar
          </Button>
          <Button variant="none" size="none" onClick={save} className="inline-flex h-8 items-center gap-2 rounded-lg bg-[var(--accent-primary)] px-3 text-sm font-semibold text-[var(--text-on-accent)] hover:bg-[var(--accent-primary-hover)]">
            <Save size={14} />
            Guardar
          </Button>
        </div>

        <div className="sr-only">
          <Laptop size={12} />
        </div>
      </div>
    </div>
  );
}
