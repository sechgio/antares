import { useEffect, useId, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, RotateCcw, Zap } from 'lucide-react';
import type { AgentReasoningEffort } from '../../api/agentApi';
import Button from '../ui/Button';
import { usePickerPopover } from './composerMenu';

const ORDER: AgentReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const LABELS: Record<AgentReasoningEffort, string> = {
  minimal: 'Mínimo',
  low: 'Bajo',
  medium: 'Medio',
  high: 'Alto',
  xhigh: 'Extra alto',
  max: 'Máximo',
};

function effective(levels: AgentReasoningEffort[], value: AgentReasoningEffort) {
  const below = levels.filter((level) => ORDER.indexOf(level) <= ORDER.indexOf(value));
  return below[below.length - 1] ?? levels[0];
}

function focusReasoningControl(panel: HTMLDivElement | null) {
  if (!panel) return;
  const target = panel.querySelector<HTMLInputElement>('input:enabled') ?? panel;
  target.focus();
}

function EffortSlider({ id, model, compact, levels, index, setIndex, commit }: {
  id: string;
  model: string;
  compact: boolean;
  levels: AgentReasoningEffort[];
  index: number;
  setIndex: (index: number) => void;
  commit: () => void;
}) {
  const adjustable = levels.length > 1;
  const progress = adjustable ? index / (levels.length - 1) * 100 : 0;
  return <>
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      {!compact && <p className="text-base font-medium text-[var(--text-primary)]">Razonamiento</p>}
      <span className="rounded-full bg-[var(--bg-input)] px-2 text-sm font-medium text-[var(--text-primary)]" aria-hidden="true">
        {LABELS[levels[index]]}
      </span>
    </div>
    {!compact && <p dir="auto" title={model} className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">{model}</p>}
    <div className={compact ? 'relative min-w-0 flex-1' : 'relative mt-1'} style={{ '--agent-effort-progress': `${progress}%` } as CSSProperties}>
      <div className="agent-effort-track" aria-hidden="true">
        {adjustable && levels.map((level) => <span key={level} />)}
      </div>
      <input
        type="range"
        min={0}
        max={levels.length - 1}
        step={1}
        value={index}
        disabled={!adjustable}
        aria-label="Nivel de razonamiento"
        aria-valuetext={LABELS[levels[index]]}
        aria-describedby={`${id}-hint`}
        className="agent-effort-slider"
        onChange={(event) => setIndex(Number(event.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
      />
    </div>
    {adjustable && !compact && (
      <div className="flex justify-between gap-2 text-sm text-[var(--text-secondary)]" aria-hidden="true">
        <span>{LABELS[levels[0]]}</span>
        <span>{LABELS[levels[levels.length - 1]]}</span>
      </div>
    )}
  </>;
}

export default function ReasoningPicker({ levels, value, model, onChange, disabled }: {
  levels: AgentReasoningEffort[];
  value: AgentReasoningEffort;
  model: string;
  onChange: (effort: AgentReasoningEffort) => void;
  disabled: boolean;
}) {
  const id = useId();
  const menu = usePickerPopover();
  const { isOpen, close, popupRef, positioned } = menu;
  const compact = menu.position?.maxHeight != null && menu.position.maxHeight < 134;
  const current = levels.indexOf(effective(levels, value));
  const [index, setIndex] = useState(current);
  const defaultLevel = effective(levels, 'low');

  useEffect(() => { setIndex(current); }, [current, isOpen]);

  useEffect(() => {
    if (disabled) close();
  }, [disabled, close]);

  useEffect(() => {
    if (positioned) focusReasoningControl(popupRef.current);
  }, [positioned, popupRef]);

  const commit = () => {
    const next = levels[index];
    if (next && next !== levels[current]) onChange(next);
  };

  return <>
    <Button
      ref={menu.triggerRef}
      variant="none"
      size="none"
      className="agent-composer-option"
      aria-label={`Razonamiento: ${LABELS[levels[current]]}`}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-controls={isOpen ? id : undefined}
      disabled={disabled}
      title={disabled ? 'Espera a que termine el turno para cambiar el razonamiento' : 'Nivel de razonamiento del modelo'}
      onClick={menu.toggle}
    >
      <Zap size={16} aria-hidden="true" />
      <span className="agent-composer-option-name">Razonamiento</span>
      <span className="agent-composer-option-detail" aria-hidden="true">{LABELS[levels[current]]}</span>
      <ChevronRight size={14} aria-hidden="true" />
    </Button>
    {isOpen && createPortal(
      <div
        ref={popupRef}
        id={id}
        role="dialog"
        aria-label="Nivel de razonamiento"
        tabIndex={-1}
        className={`${menu.panelClassName} agent-effort-panel custom-scrollbar ${compact ? 'flex items-center gap-2' : ''}`}
        style={menu.panelStyle}
        onKeyDown={menu.dismissOnKey}
        onBlur={(event) => {
          if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)
            && !menu.triggerRef.current?.contains(event.relatedTarget)) close();
        }}
      >
        <EffortSlider id={id} model={model} compact={compact} levels={levels} index={index} setIndex={setIndex} commit={commit} />
        <p id={`${id}-hint`} className="sr-only">Más razonamiento puede tardar y consumir más.</p>
        <div className={compact ? undefined : 'mt-1 flex flex-wrap justify-between border-t border-[var(--border-subtle)] pt-0.5'}>
          {!compact && (
            <Button size="none" variant="ghost" className="min-h-7 rounded-md px-1.5 text-sm" title="Usa el menor nivel de razonamiento disponible"
              disabled={levels.length < 2} aria-pressed={current === 0} onClick={() => {
                setIndex(0);
                if (current !== 0) onChange(levels[0]);
              }}>
              Modo rápido
            </Button>
          )}
          <Button
            variant="none"
            size="none"
            className="flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-sm text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-input)] enabled:hover:text-[var(--text-primary)] focus-visible:ring-offset-0"
            aria-label={`Restablecer razonamiento a ${LABELS[defaultLevel]}`}
            title={compact ? 'Restablecer razonamiento' : undefined}
            disabled={levels[current] === defaultLevel && levels[index] === defaultLevel}
            onClick={() => {
              setIndex(levels.indexOf(defaultLevel));
              if (levels[current] !== defaultLevel) onChange(defaultLevel);
            }}
          >
            <RotateCcw size={13} aria-hidden="true" />
            {!compact && 'Restablecer'}
          </Button>
        </div>
      </div>, document.body,
    )}
  </>;
}
