import { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Save, FolderOpen, ChevronDown, Trash2, Check, Settings2 } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import { useAnchoredPopover } from '@/hooks/useAnchoredPopover';
import Button from '@/components/ui/Button';
import { useToast } from '@/hooks/useToast';

export interface ConversionConfig {
  formato: string;
  calidad: number;
  conversionEnabled?: boolean;
  resizeEnabled: boolean;
  resizeAncho: string;
  resizeAlto: string;
  keepExif: boolean;
  usarRename: boolean;
  patron: string;
  secuencia: number;
  useFilenameSeq: boolean;
  namingMode: string;
}

interface SavedPreset {
  id: string;
  name: string;
  config: ConversionConfig;
  createdAt: number;
}

interface ConversionPresetsProps {
  currentConfig: ConversionConfig;
  onLoadConfig: (config: ConversionConfig) => void;
  className?: string;
}

const DEFAULT_PRESETS: SavedPreset[] = [
  {
    id: 'preset_web',
    name: 'Web Rápida',
    createdAt: 0,
    config: {
      formato: 'WEBP',
      calidad: 80,
      conversionEnabled: true,
      resizeEnabled: true,
      resizeAncho: '1920',
      resizeAlto: '1080',
      keepExif: false,
      usarRename: true,
      patron: '{codigo}_{nombre}_{seq}{ext}',
      secuencia: 1,
      useFilenameSeq: true,
      namingMode: 'code_name',
    },
  },
  {
    id: 'preset_print',
    name: 'Alta Calidad',
    createdAt: 0,
    config: {
      formato: 'PNG',
      calidad: 100,
      conversionEnabled: true,
      resizeEnabled: false,
      resizeAncho: '',
      resizeAlto: '',
      keepExif: true,
      usarRename: true,
      patron: '{codigo}_{nombre}_{seq}{ext}',
      secuencia: 1,
      useFilenameSeq: true,
      namingMode: 'code_name',
    },
  },
  {
    id: 'preset_archive',
    name: 'Archivo JPEG',
    createdAt: 0,
    config: {
      formato: 'JPEG',
      calidad: 95,
      conversionEnabled: true,
      resizeEnabled: false,
      resizeAncho: '',
      resizeAlto: '',
      keepExif: true,
      usarRename: true,
      patron: 'img_{seq}{ext}',
      secuencia: 1,
      useFilenameSeq: false,
      namingMode: 'sequential',
    },
  },
  {
    id: 'preset_social',
    name: 'Redes Sociales',
    createdAt: 0,
    config: {
      formato: 'JPEG',
      calidad: 85,
      conversionEnabled: true,
      resizeEnabled: true,
      resizeAncho: '1080',
      resizeAlto: '1080',
      keepExif: false,
      usarRename: false,
      patron: '',
      secuencia: 1,
      useFilenameSeq: true,
      namingMode: 'keep',
    },
  },
];

const STORAGE_KEY = 'antares_conversion_presets';

function isSavedPreset(value: unknown): value is SavedPreset {
  if (!value || typeof value !== 'object') return false;
  const preset = value as Record<string, unknown>;
  return (
    typeof preset.id === 'string' &&
    typeof preset.name === 'string' &&
    Boolean(preset.config) &&
    typeof preset.config === 'object'
  );
}

function isPresetList(value: unknown): value is SavedPreset[] {
  return Array.isArray(value) && value.every(isSavedPreset);
}

function loadPresets(): SavedPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (isPresetList(parsed)) return parsed;
  } catch {
    throw new Error('No se pudieron leer las configuraciones de conversión.');
  }
  throw new Error('Formato de configuraciones de conversión desconocido.');
}

export default function ConversionPresets({ currentConfig, onLoadConfig, className = '' }: ConversionPresetsProps) {
  const [saveMode, setSaveMode] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [customPresets, setCustomPresets] = useState<SavedPreset[]>(loadPresets);
  const { addToast } = useToast();
  function savePresets(presets: SavedPreset[], onSaved?: () => void) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
      setCustomPresets(presets);
      onSaved?.();
    } catch {
      addToast({ type: 'error', message: 'No se pudieron guardar las configuraciones de conversión.' });
    }
  }
  const {
    isOpen: open,
    position: menuPosition,
    triggerRef: anchorRef,
    popupRef: menuRef,
    close,
    toggle,
  } = useAnchoredPopover<HTMLDivElement>({
    estimatedHeight: 400,
    estimatedWidth: 320,
    align: 'end',
    direction: 'down',
    gap: 8,
  });

  const closeMenu = useCallback(() => {
    close();
    setSaveMode(false);
  }, [close]);

  useEffect(() => {
    if (!open) setSaveMode(false);
  }, [open]);

  const handleSave = () => {
    const name = saveName.trim();
    if (!name) return;
    const newPreset: SavedPreset = {
      id: `custom_${Date.now()}`,
      name,
      config: { ...currentConfig },
      createdAt: Date.now(),
    };
    savePresets([...customPresets, newPreset], () => {
      setSaveName('');
      setSaveMode(false);
    });
  };

  const handleDelete = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    savePresets(customPresets.filter((p) => p.id !== id));
  };

  const handleLoad = (preset: SavedPreset) => {
    onLoadConfig(preset.config);
    closeMenu();
  };

  return (
    <div className={className} ref={anchorRef}>
      <Button variant="none" size="none"
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="menu" aria-label="Configuración"
        className="inline-flex h-8 items-center gap-2 rounded-lg px-3 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] aria-expanded:bg-[var(--bg-elevated)] aria-expanded:text-[var(--text-primary)]"
      >
        <Settings2 className="h-4 w-4" />
        <span className="hidden sm:inline">Configuración</span>
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </Button>

      {open && menuPosition && createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ top: menuPosition.top, left: menuPosition.left }}
            className="fixed z-popover w-[min(20rem,calc(100vw-1rem))] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-lg overflow-hidden animate-scale-in"
          >
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
            <span className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">Presets</span>
            <Button variant="none" size="none"
              onClick={() => setSaveMode((v) => !v)}
              className="text-xs font-semibold text-[var(--accent-text)] hover:text-[var(--accent-primary-hover)] transition-colors"
            >
              {saveMode ? 'Cancelar' : '+ Guardar actual'}
            </Button>
          </div>

          {saveMode && (
            <div className="p-3 border-b border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_50%,transparent)] space-y-2">
              <input
                type="text"
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder="Nombre del preset..."
                className="w-full bg-[var(--bg-input)] text-[var(--text-primary)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-base outline-none focus:border-[var(--accent-primary)] transition-colors"
                onKeyDown={(e) => { if (e.key === 'Enter') handleSave(); }}
                autoFocus
              />
              <Button variant="none" size="none"
                onClick={handleSave}
                disabled={!saveName.trim()}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-base font-medium bg-[var(--accent-primary)] text-[var(--text-on-accent)] disabled:opacity-40 hover:bg-[var(--accent-primary-hover)] transition-colors"
              >
                <Save className="h-3.5 w-3.5" />
                Guardar configuración
              </Button>
            </div>
          )}

          <div className="max-h-80 overflow-y-auto py-1">
            <div className="px-3 py-1.5">
              <span className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">Predeterminados</span>
            </div>
            {DEFAULT_PRESETS.map((preset) => (
              <Button variant="none" size="none"
                key={preset.id}
                onClick={() => handleLoad(preset)}
                className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-[var(--bg-elevated)] transition-colors group"
              >
                <FolderOpen className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent-text)] transition-colors shrink-0" />
                <div className="flex-1 min-w-0">
                  <span className="block text-base font-medium text-[var(--text-primary)]">{preset.name}</span>
                  <span className="block text-xs text-[var(--text-muted)] truncate">
                    {preset.config.formato} · {preset.config.calidad}% · {preset.config.resizeEnabled ? `${preset.config.resizeAncho}×${preset.config.resizeAlto}` : 'Original'}
                  </span>
                </div>
              </Button>
            ))}

            {customPresets.length > 0 && (
              <>
                <div className="px-3 py-1.5 mt-1 border-t border-[var(--border-subtle)]">
                  <span className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">Personalizados</span>
                </div>
                {customPresets.map((preset) => (
                  <Button variant="none" size="none"
                    key={preset.id}
                    onClick={() => handleLoad(preset)}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-[var(--bg-elevated)] transition-colors group"
                  >
                    <Check className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent-green)] transition-colors shrink-0" />
                    <div className="flex-1 min-w-0">
                      <span className="block text-base font-medium text-[var(--text-primary)]">{preset.name}</span>
                      <span className="block text-xs text-[var(--text-muted)] truncate">
                        {preset.config.formato} · {preset.config.calidad}%
                      </span>
                    </div>
                    <WithHoverTooltip label="Eliminar" placement="bottom">
                      <Button variant="none" size="none"
                        onClick={(e) => handleDelete(preset.id, e)}
                        aria-label="Eliminar"
                        className="opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 group-focus-within:opacity-100 p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--accent-red)] hover:bg-[color:color-mix(in_srgb,var(--accent-red)_10%,transparent)] transition"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </WithHoverTooltip>
                  </Button>
                ))}
              </>
            )}
          </div>
          </div>,
        document.body,
      )}
    </div>
  );
}
