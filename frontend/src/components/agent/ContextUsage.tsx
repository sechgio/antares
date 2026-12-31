import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Gauge, Minimize2, Pencil, RotateCcw, X } from 'lucide-react';
import type { AgentUsage, CompactionThresholds } from '../../api/agentApi';
import Button from '../ui/Button';
import { MENU_ROW, usePickerPopover } from './composerMenu';

export function formatTokens(value: number): string {
  const compact = (n: number) => n.toFixed(1).replace(/\.0$/, '').replace('.', ',');
  if (value >= 1_000_000) return `${compact(value / 1_000_000)} M`;
  if (value >= 1000) return `${compact(value / 1000)} k`;
  return String(value);
}

export function formatCost(value: number): string {
  if (value > 0 && value < 0.0001) return '<$0,0001';
  const decimals = value > 0 && value < 1 ? 4 : 2;
  return `$${new Intl.NumberFormat('es', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value)}`;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
      <dt className="text-[var(--text-secondary)]">{label}</dt>
      <dd className="ml-auto text-right">{children}</dd>
    </div>
  );
}

type ChangeThreshold = (tokens: number | null) => void;

function Threshold({ value, change }: { value: CompactionThresholds; change?: ChangeThreshold }) {
  const [editing, setEditing] = useState(false);
  const edit = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => { setEditing(false); }, [value.compact, value.source]);
  useLayoutEffect(() => {
    if (!editing && wasEditing.current) edit.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  if (value.enabled === false) return <p className="py-1 text-[var(--text-secondary)]">Compactación automática desactivada</p>;
  const source = { recommended: 'Recomendado', session: 'Esta conversación', workspace: 'Espacio de trabajo' };
  const detail = `${value.compact.toLocaleString('es')} tokens · ${source[value.source ?? 'recommended']}`;
  const { min, max } = value;
  const summary = (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-sm font-medium">Umbral de compactación</span>
      <span className="text-xs text-[var(--text-secondary)]">{detail}</span>
    </span>
  );
  if (!change || min == null || max == null) return summary;
  if (editing) return (
    <ThresholdEditor value={value} min={min} max={max} change={change} cancel={() => setEditing(false)} />
  );
  return (
    <button type="button" ref={edit} aria-label="Editar umbral de compactación"
      aria-description={detail}
      onClick={() => setEditing(true)}
      className="group -mx-2 flex w-[calc(100%+1rem)] items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-[var(--bg-input)] focus-visible:-outline-offset-1">
      {summary}
      <Pencil size={14} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]" />
    </button>
  );
}

function ThresholdEditor({ value, min, max, change, cancel }: {
  value: CompactionThresholds;
  min: number;
  max: number;
  change: ChangeThreshold;
  cancel: () => void;
}) {
  const [draft, setDraft] = useState(String(value.compact));
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const tokens = Number(draft);
  const valid = draft !== '' && Number.isSafeInteger(tokens) && tokens >= min && tokens <= max;
  const save = valid && tokens !== value.compact;
  return (
    <div className="space-y-1.5 py-1" onKeyDown={(event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }}>
      <p className="text-sm font-medium">Umbral de compactación</p>
      <div className="flex items-center gap-1">
        <label className="flex min-w-0 flex-1 items-center gap-1 rounded-md border border-[var(--border-medium)] bg-[var(--bg-input)] px-2 focus-within:border-[var(--border-active)]">
          <input ref={input} type="number" min={min} max={max} value={draft} aria-label="Umbral en tokens"
            aria-invalid={!valid} onChange={event => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (save && !event.repeat) change(tokens);
            }}
            className="h-7 min-w-0 flex-1 bg-transparent text-sm focus-visible:outline-none [&::-webkit-inner-spin-button]:appearance-none" />
          <span className="text-[var(--text-secondary)]">tokens</span>
        </label>
        <Button size="none" variant="ghost" className="size-7 shrink-0" aria-label="Cancelar" title="Cancelar (Esc)" onClick={cancel}>
          <X size={15} aria-hidden="true" />
        </Button>
        <Button size="none" variant="primary" className="size-7 shrink-0 disabled:text-[var(--text-primary)]" aria-label="Guardar" title="Guardar (Intro)" disabled={!save} onClick={() => change(tokens)}>
          <Check size={16} aria-hidden="true" />
        </Button>
      </div>
      {!valid && <p role="alert" className="text-[var(--accent-red)]">Elige un entero entre {min.toLocaleString('es')} y {max.toLocaleString('es')}.</p>}
      {value.source === 'session' && (
        <button type="button" onClick={() => change(null)}
          className="flex items-center gap-1.5 py-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <RotateCcw size={13} aria-hidden="true" /> Restablecer
        </button>
      )}
    </div>
  );
}

interface ContextUsageProps {
  usage: AgentUsage | null;
  contextWindow?: number | null;
  thresholds?: CompactionThresholds | null;
  compacting?: boolean;
  onCompact?: () => void;
  onThreshold?: ChangeThreshold;
}

function contextSummary({ usage, contextWindow, thresholds }: ContextUsageProps) {
  const used = usage ? (usage.context ?? usage.input + usage.output) : 0;
  const max = (contextWindow && contextWindow > 0 ? contextWindow : 0)
    || (usage?.window && usage.window > 0 ? usage.window : 0);
  const ratio = max ? Math.min(1, used / max) : 0;
  const percent = `${new Intl.NumberFormat('es', { maximumFractionDigits: 1 }).format(ratio * 100)}%`;
  const level: 'ok' | 'warn' | 'critical' = thresholds && max && used >= thresholds.compact
    ? 'critical'
    : thresholds && max && used >= thresholds.warn ? 'warn' : 'ok';
  const color = level === 'critical' ? 'var(--accent-red)' : level === 'warn' ? 'var(--accent-yellow)' : undefined;
  const tokens = `${formatTokens(used)}${max ? ` / ${formatTokens(max)}` : ' tokens'}`;
  return { max, ratio, percent, color, tokens };
}

export function ContextPicker(props: ContextUsageProps) {
  const id = useId();
  const menu = usePickerPopover();
  const { positioned, popupRef } = menu;
  useEffect(() => {
    if (positioned) popupRef.current?.focus();
  }, [positioned, popupRef]);

  const { usage, compacting, thresholds, onCompact } = props;
  if (!usage && !compacting && !onCompact && !thresholds) return null;
  const { max, percent, color, tokens } = contextSummary(props);
  const detail = compacting ? 'Compactando…' : usage ? (max ? percent : tokens) : 'Ajustes';
  return <>
    <Button
      ref={menu.triggerRef}
      variant="none"
      size="none"
      className="agent-composer-option"
      aria-label={`Contexto: ${detail}`}
      aria-haspopup="dialog"
      aria-expanded={menu.isOpen}
      aria-controls={menu.isOpen ? id : undefined}
      title={usage ? tokens : 'Opciones de contexto'}
      onClick={menu.toggle}
    >
      <Gauge size={16} aria-hidden="true" />
      <span className="agent-composer-option-name">Contexto</span>
      <span className="agent-composer-option-detail tabular-nums" style={{ color }}>{detail}</span>
      <ChevronRight size={14} aria-hidden="true" />
    </Button>
    {menu.isOpen && createPortal(
      <div
        ref={popupRef}
        id={id}
        role="dialog"
        aria-label="Opciones de contexto"
        tabIndex={-1}
        className={`${menu.panelClassName} custom-scrollbar overflow-y-auto`}
        style={menu.panelStyle}
        onKeyDown={menu.dismissOnKey}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && !event.currentTarget.contains(next) && next !== menu.triggerRef.current) menu.close();
        }}
      >
        <ContextUsage {...props} />
      </div>, document.body,
    )}
  </>;
}

export default function ContextUsage(props: ContextUsageProps) {
  const { usage, thresholds, compacting, onCompact, onThreshold } = props;
  if (!usage && !compacting && !onCompact && !thresholds) return null;
  const { max, ratio, percent, color, tokens } = contextSummary(props);
  const turn = usage?.turn;
  const cost = usage?.cost ?? 0;
  const showCost = cost > 0 || (turn?.cost ?? 0) > 0;
  const compactions = usage?.compactions ?? 0;

  return (
    <div role="group" aria-label="Contexto usado" className="min-w-0 px-2 py-1.5 text-xs tabular-nums text-[var(--text-primary)]">
      {usage && <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Gauge size={16} className="text-[var(--text-secondary)]" aria-hidden="true" />
          Contexto
        </span>
        <span className="agent-context-tokens ml-auto text-[var(--text-secondary)]">{tokens}</span>
        {max > 0 && (
          <span className="agent-context-percent font-medium" style={{ color }}>{percent}</span>
        )}
      </div>}
      {usage && max > 0 && (
        <div className="relative my-1.5">
          <div
            role="progressbar"
            aria-label="Proporción del contexto usada"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(ratio * 100)}
            aria-valuetext={percent}
            aria-description={thresholds ? `Aviso en ${formatTokens(thresholds.warn)} tokens. Compactación en ${formatTokens(thresholds.compact)} tokens.` : undefined}
            className="h-1 overflow-hidden rounded-full bg-[var(--border-medium)]"
          >
            <div className="h-full rounded-full" style={{ width: `${ratio * 100}%`, backgroundColor: color ?? 'var(--accent-primary)' }} />
          </div>
          {thresholds && [thresholds.warn, thresholds.compact].map((mark, i) => mark < max && (
            <span key={i} aria-hidden="true" className={`absolute -top-0.5 h-2 w-px ${i ? 'bg-[var(--accent-red)]' : 'bg-[var(--accent-yellow)]'}`} style={{ left: `${(mark / max) * 100}%` }} />
          ))}
        </div>
      )}
      {usage && (
        <dl className="mt-1 space-y-px leading-normal">
          <Row label="Entrada">{formatTokens(usage.input)}</Row>
          <Row label="Salida">{formatTokens(usage.output)}</Row>
          {!!usage.cached && (
            <Row label="En caché">
              {formatTokens(usage.cached)}{usage.prompt ? ` · ${Math.round(usage.cached / usage.prompt * 100)}%` : ''}
            </Row>
          )}
          {turn && <Row label="Último turno">{formatTokens(turn.input)} ent. · {formatTokens(turn.output)} sal.</Row>}
          {showCost && <Row label="Coste del turno">{formatCost(turn?.cost ?? 0)}</Row>}
          {showCost && <Row label="Coste de la sesión">{formatCost(cost)}</Row>}
          {compactions > 0 && <Row label="Compactaciones">{compactions}</Row>}
        </dl>
      )}
      {thresholds && (
        <div className={usage ? 'mt-2 border-t border-[var(--border-subtle)] pt-1' : undefined}>
          <Threshold value={thresholds} change={onThreshold} />
        </div>
      )}
      {onCompact && (
        <div className={usage || thresholds ? '-mx-2 mt-1 border-t border-[var(--border-subtle)] pt-1' : '-mx-2'}>
          <button type="button" disabled={compacting} onClick={onCompact}
            className={`${MENU_ROW} gap-2 disabled:opacity-50`}>
            <Minimize2 size={15} aria-hidden="true" className="text-[var(--text-secondary)]" />
            Compactar contexto
          </button>
        </div>
      )}
      {compacting && <p role="status" className="mt-1 text-[var(--text-secondary)]">Compactando el contexto…</p>}
    </div>
  );
}
