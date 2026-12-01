import { Plus } from 'lucide-react';
import PaintRow from '../../PaintRow';
import { PropRow, SectionHeader } from '../shared';
import type { SectionProps } from '../types';
import CanvasSelect from '../../CanvasSelect';
import {
  applyLineStrokeWeight,
  parseStrokeAlign,
  parseStrokeDash,
  STROKE_WEIGHT_MAX_PX,
  STROKE_WEIGHT_MIN_PX,
  STROKE_WEIGHT_STEP_PX,
  type StrokeAlign,
  type StrokeDash,
} from '../../../ops/layerStyle';
import { parseStrokeCap } from '../../../ops/pathGeometry';
import type { StrokeCap } from '../../../types';
import Button from '@/components/ui/Button';

const STROKE_CAP_OPTIONS: { value: StrokeCap; label: string }[] = [
  { value: 'none', label: 'Ninguno' },
  { value: 'round', label: 'Redondo' },
  { value: 'square', label: 'Cuadrado' },
  { value: 'arrow', label: 'Flecha' },
];

export default function StrokeSection({
  layer,
  pageColors,
  isLine,
  hasStroke,
  strokeWeightPx,
  strokeWeightPct,
  setStrokeWeight,
  setVars,
  setVar,
  setVarsLive,
  onChange,
  onCommitLive,
}: SectionProps) {
  return (
    <div className="canvas-section">
      <SectionHeader title="Trazo">
        <Button variant="none" size="none"
          className="canvas-paint-icon"
          aria-label="Añadir trazo"
          disabled={hasStroke}
          onClick={() => {
            if (layer.type === 'line') {
              onChange(
                applyLineStrokeWeight(
                  {
                    ...layer,
                    cssVars: {
                      ...layer.cssVars,
                      '--border-color': layer.cssVars['--border-color'] || '#000000',
                      '--stroke-opacity': '100',
                      '--stroke-align': 'center',
                    },
                  },
                  1,
                ),
              );
              return;
            }
            setVars({
              '--border-color': '#000000',
              '--border-width': '1px',
              '--stroke-opacity': '100',
              '--stroke-visible': '1',
              '--stroke-align': 'inside',
            });
          }}
        >
          <Plus className="h-3.5 w-3.5" />
        </Button>
      </SectionHeader>
      {hasStroke ? (
        <>
          <PaintRow
            color={layer.cssVars['--border-color'] || '#000000'}
            opacity={Number(layer.cssVars['--stroke-opacity'] ?? 100)}
            visible={layer.cssVars['--stroke-visible'] !== '0'}
            pageColors={pageColors}
            onPaintChange={(c, o) =>
              setVarsLive({
                '--border-color': c,
                '--stroke-opacity': String(o),
                '--stroke-visible': '1',
              })
            }
            onPaintCommit={onCommitLive}
            onVisibleChange={(v) => setVar('--stroke-visible', v ? '1' : '0')}
            onRemove={() => {
              if (layer.type === 'line') {
                onChange(applyLineStrokeWeight(layer, 0));
                return;
              }
              setVars({
                '--border-width': '0px',
                '--stroke-visible': '0',
              });
            }}
          />
          <div className="mt-2 canvas-inspector-stack">
            <PropRow label="Posición">
              <CanvasSelect
                value={isLine ? 'center' : parseStrokeAlign(layer.cssVars['--stroke-align'])}
                disabled={isLine}
                aria-label="Posición de trazo"
                onChange={(val) => setVar('--stroke-align', val as StrokeAlign)}
                options={[
                  ...(!isLine ? [{ value: 'inside', label: 'Interior' }] : []),
                  { value: 'center', label: 'Centro' },
                  ...(!isLine ? [{ value: 'outside', label: 'Exterior' }] : []),
                ]}
              />
            </PropRow>
            <PropRow label="Estilo">
              <CanvasSelect
                value={parseStrokeDash(layer.cssVars['--stroke-dash'])}
                aria-label="Estilo de trazo"
                onChange={(val) => setVar('--stroke-dash', val as StrokeDash)}
                options={[
                  { value: 'solid', label: 'Continuo' },
                  { value: 'dashed', label: 'Discontinuo' },
                  { value: 'dotted', label: 'Punteado' },
                ]}
              />
            </PropRow>
            <PropRow label="Peso">
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  className="h-1 min-w-0 flex-1 cursor-pointer appearance-none rounded-full outline-none [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-[var(--bg-base)] [&::-webkit-slider-thumb]:bg-[var(--accent-primary)] [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:cursor-pointer [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-[var(--bg-base)] [&::-moz-range-thumb]:bg-[var(--accent-primary)] [&::-moz-range-track]:h-1 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-transparent"
                  style={{
                    background: `linear-gradient(to right, var(--cv-accent) 0%, var(--cv-accent) ${strokeWeightPct}%, var(--cv-border) ${strokeWeightPct}%, var(--cv-border) 100%)`,
                  }}
                  min={STROKE_WEIGHT_MIN_PX}
                  max={STROKE_WEIGHT_MAX_PX}
                  step={STROKE_WEIGHT_STEP_PX}
                  value={strokeWeightPx}
                  aria-label="Peso del trazo"
                  onChange={(e) => setStrokeWeight(Number(e.target.value))}
                  onPointerUp={() => onCommitLive?.()}
                  onKeyUp={() => onCommitLive?.()}
                />
                <input
                  type="number"
                  className="canvas-input w-[4.25rem] shrink-0"
                  min={STROKE_WEIGHT_MIN_PX}
                  max={STROKE_WEIGHT_MAX_PX}
                  step={STROKE_WEIGHT_STEP_PX}
                  value={strokeWeightPx}
                  aria-label="Peso del trazo (px)"
                  title={`Grosor en px (${STROKE_WEIGHT_MIN_PX}–${STROKE_WEIGHT_MAX_PX})`}
                  onChange={(e) => setStrokeWeight(Number(e.target.value))}
                  onBlur={() => onCommitLive?.()}
                />
              </div>
            </PropRow>
            {isLine && (
              <div className="flex gap-1.5">
                <CanvasSelect
                  value={parseStrokeCap(layer.cssVars['--stroke-start'])}
                  aria-label="Punto de partida"
                  onChange={(val) => setVar('--stroke-start', val as StrokeCap)}
                  options={STROKE_CAP_OPTIONS}
                />
                <CanvasSelect
                  value={parseStrokeCap(layer.cssVars['--stroke-end'])}
                  aria-label="Punto final"
                  onChange={(val) => setVar('--stroke-end', val as StrokeCap)}
                  options={STROKE_CAP_OPTIONS}
                />
              </div>
            )}
          </div>
        </>
      ) : (
        <p className="text-xs" style={{ color: 'var(--cv-text-muted)' }}>
          Sin trazo
        </p>
      )}
    </div>
  );
}
