import type { ConversionConfig } from './ConversionPresets';
import { useState } from 'react';
import Card from '../ui/Card';
import Toggle from '../ui/Toggle';
import Input from '../ui/Input';
import { Camera, Maximize2, SlidersHorizontal, Info, Film } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import Button from '@/components/ui/Button';
import { choiceClass, SECTION_LABEL } from './choiceStyles';

interface OptionsCardProps extends Required<Pick<ConversionConfig,
  'formato' | 'calidad' | 'resizeEnabled' | 'resizeAncho' | 'resizeAlto' | 'keepExif' | 'conversionEnabled'
>> {
  formatos: string[];
  onFormatoChange: (f: string) => void;
  onCalidadChange: (c: number) => void;
  onToggleResize: (v: boolean) => void;
  onResizeAnchoChange: (v: string) => void;
  onResizeAltoChange: (v: string) => void;
  onToggleExif: (v: boolean) => void;
  onToggleConversion: (v: boolean) => void;
  hasVideos?: boolean;
}

const QUALITY_PRESETS = [
  { label: 'Ultra', value: 100, desc: 'Máxima calidad' },
  { label: 'Alta', value: 95, desc: 'Recomendado' },
  { label: 'Web', value: 80, desc: 'Equilibrado' },
  { label: 'Ligero', value: 60, desc: 'Menor tamaño' },
];

const INFO_TAG = 'rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-2xs font-medium text-[var(--text-secondary)]';

const FORMAT_INFO: Record<string, { desc: string; lossless: boolean; supportsAlpha: boolean; bestFor: string }> = {
  JPEG: { desc: 'Compresión con pérdida, ideal para fotos.', lossless: false, supportsAlpha: false, bestFor: 'Fotografía web' },
  JPG: { desc: 'Igual que JPEG.', lossless: false, supportsAlpha: false, bestFor: 'Fotografía web' },
  PNG: { desc: 'Sin pérdida, transparencia soportada.', lossless: true, supportsAlpha: true, bestFor: 'Gráficos, logos' },
  WEBP: { desc: 'Excelente compresión, transparencia.', lossless: true, supportsAlpha: true, bestFor: 'Web moderna' },
  TIFF: { desc: 'Sin compresión, alta fidelidad.', lossless: true, supportsAlpha: true, bestFor: 'Impresión profesional' },
  BMP: { desc: 'Sin compresión, archivos grandes.', lossless: true, supportsAlpha: false, bestFor: 'Compatibilidad legacy' },
  GIF: { desc: 'Animaciones y transparencia simple.', lossless: false, supportsAlpha: true, bestFor: 'Animaciones simples' },
  ICO: { desc: 'Iconos de Windows.', lossless: true, supportsAlpha: true, bestFor: 'Favicons' },
  PDF: { desc: 'Documento portable con imágenes.', lossless: true, supportsAlpha: false, bestFor: 'Documentos' },
};

export default function OptionsCard({
  formato, formatos, onFormatoChange,
  calidad, onCalidadChange,
  resizeEnabled, onToggleResize,
  resizeAncho, resizeAlto, onResizeAnchoChange, onResizeAltoChange,
  keepExif, onToggleExif,
  conversionEnabled, onToggleConversion,
  hasVideos = false,
}: OptionsCardProps) {
  const [showFormatInfo, setShowFormatInfo] = useState(false);
  const formatInfo = FORMAT_INFO[formato] || FORMAT_INFO['JPEG'];

  return (
    <Card padding="none" className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <SlidersHorizontal className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <h3 className="shrink-0 text-base font-semibold text-[var(--text-primary)]">Conversión</h3>
          {conversionEnabled && (
            <span className="min-w-0 truncate text-sm tabular-nums text-[var(--text-muted)]">{`${formato} · ${calidad}%`}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          <span className="text-xs font-medium text-[var(--text-muted)]">
            {conversionEnabled ? 'Activa' : 'Solo renombrar'}
          </span>
          <Toggle checked={conversionEnabled} onChange={onToggleConversion} aria-label="Activar conversión" />
        </div>
      </div>

      {hasVideos && conversionEnabled && (
        <p className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <Film className="h-3.5 w-3.5 shrink-0 text-[var(--accent-yellow)]" />
          Videos: copia directa, sin convertir
        </p>
      )}

      {!conversionEnabled && (
        <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-sm text-[var(--text-secondary)]">
          La conversión está desactivada. Los archivos se copiarán al destino con el nuevo nombre y conservarán su formato original.
        </p>
      )}

      {conversionEnabled && (
        <>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className={SECTION_LABEL}>Formato de salida</label>
              <WithHoverTooltip label="Información del formato" placement="bottom">
                <Button variant="none" size="none"
                  onClick={() => setShowFormatInfo((v) => !v)}
                  aria-label="Información del formato"
                  aria-expanded={showFormatInfo}
                  className="rounded-md p-0.5 text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                >
                  <Info className="h-3.5 w-3.5" />
                </Button>
              </WithHoverTooltip>
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {formatos.map((f) => {
                const info = FORMAT_INFO[f];
                return (
                  <WithHoverTooltip key={f} label={info?.desc || f} placement="bottom">
                    <Button variant="none" size="none"
                      onClick={() => onFormatoChange(f)}
                      aria-label={info?.desc || f}
                      aria-pressed={f === formato}
                      className={`h-9 w-full rounded-lg border text-xs font-semibold tracking-wide transition-colors duration-150 ${choiceClass(f === formato)}`}
                    >
                      {f}
                    </Button>
                  </WithHoverTooltip>
                );
              })}
            </div>
            {showFormatInfo && (
              <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 animate-fade-in">
                <p className="text-xs text-[var(--text-secondary)]">{formatInfo.desc}</p>
                <div className="flex flex-wrap gap-1.5">
                  {formatInfo.lossless && <span className={INFO_TAG}>Sin pérdida</span>}
                  {formatInfo.supportsAlpha && <span className={INFO_TAG}>Transparencia</span>}
                  <span className={INFO_TAG}>{formatInfo.bestFor}</span>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            <div className="flex items-baseline justify-between">
              <label className={SECTION_LABEL}>Calidad de compresión</label>
              <span className="text-sm font-semibold tabular-nums text-[var(--text-primary)]">{calidad}%</span>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {QUALITY_PRESETS.map((preset) => {
                const active = calidad === preset.value;
                return (
                  <Button variant="none" size="none"
                    key={preset.label}
                    onClick={() => onCalidadChange(preset.value)}
                    aria-pressed={active}
                    className={`flex min-w-0 flex-col items-center gap-0.5 rounded-lg border px-1.5 py-2 text-center transition-colors duration-150 ${choiceClass(active)}`}
                  >
                    <span className="text-xs font-semibold">{preset.label}</span>
                    <span className={`text-2xs leading-tight ${active ? 'text-[var(--accent-text)] opacity-80' : 'text-[var(--text-muted)]'}`}>{preset.desc}</span>
                  </Button>
                );
              })}
            </div>

            <div className="pt-1">
              <input
                type="range"
                min={1}
                max={100}
                value={calidad}
                onChange={(e) => onCalidadChange(parseInt(e.target.value))}
                aria-label="Calidad de compresión"
                className="w-full h-1.5 bg-[var(--bg-elevated)] rounded-full appearance-none cursor-pointer accent-[var(--accent-primary)]"
                style={{
                  background: `linear-gradient(to right, var(--accent-primary) 0%, var(--accent-primary) ${calidad}%, var(--bg-elevated) ${calidad}%, var(--bg-elevated) 100%)`,
                }}
              />
              <div className="mt-1.5 flex justify-between text-2xs tabular-nums text-[var(--text-muted)]">
                <span>1%</span>
                <span>50%</span>
                <span>100%</span>
              </div>
            </div>
          </div>

          <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3.5">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <Maximize2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                  <div className="min-w-0">
                    <span className="block text-sm font-medium text-[var(--text-primary)]">Redimensionar</span>
                    <span className="block text-xs text-[var(--text-muted)]">Ajustar dimensiones de salida</span>
                  </div>
                </div>
                <Toggle checked={resizeEnabled} onChange={onToggleResize} aria-label="Activar redimensionado" />
              </div>

              {resizeEnabled && (
                <div className="flex items-end gap-2 pl-[26px] animate-fade-in">
                  <div className="min-w-0 flex-1">
                    <label className="mb-1 block text-2xs font-medium text-[var(--text-muted)]">Ancho (px)</label>
                    <Input
                      type="number"
                      placeholder="1920"
                      value={resizeAncho}
                      onChange={(e) => onResizeAnchoChange(e.target.value)}
                      className="w-full text-center tabular-nums"
                    />
                  </div>
                  <span className="pb-2.5 text-sm text-[var(--text-muted)]">×</span>
                  <div className="min-w-0 flex-1">
                    <label className="mb-1 block text-2xs font-medium text-[var(--text-muted)]">Alto (px)</label>
                    <Input
                      type="number"
                      placeholder="1080"
                      value={resizeAlto}
                      onChange={(e) => onResizeAltoChange(e.target.value)}
                      className="w-full text-center tabular-nums"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <Camera className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                <div className="min-w-0">
                  <span className="block text-sm font-medium text-[var(--text-primary)]">Preservar metadatos</span>
                  <span className="block text-xs text-[var(--text-muted)]">Cámara, fecha y GPS (EXIF)</span>
                </div>
              </div>
              <Toggle checked={keepExif} onChange={onToggleExif} aria-label="Conservar metadatos EXIF" />
            </div>
          </div>
        </>
      )}
    </Card>
  );
}
