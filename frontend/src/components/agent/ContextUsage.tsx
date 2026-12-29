import type { ReactNode } from 'react';
import { Gauge } from 'lucide-react';
import type { AgentUsage, CompactionThresholds } from '../../api/agentApi';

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

export default function ContextUsage({ usage, contextWindow, thresholds, compacting }: {
  usage: AgentUsage | null;
  contextWindow?: number | null;
  thresholds?: CompactionThresholds | null;
  compacting?: boolean;
}) {
  if (!usage && !compacting) return null;
  const used = usage ? (usage.context ?? usage.input + usage.output) : 0;
  const max = (contextWindow && contextWindow > 0 ? contextWindow : 0)
    || (usage?.window && usage.window > 0 ? usage.window : 0);
  const ratio = max ? Math.min(1, used / max) : 0;
  const percent = `${new Intl.NumberFormat('es', { maximumFractionDigits: 1 }).format(ratio * 100)}%`;
  const level: 'ok' | 'warn' | 'critical' = thresholds && max && used >= thresholds.compact
    ? 'critical'
    : thresholds && max && used >= thresholds.warn ? 'warn' : 'ok';
  const turn = usage?.turn;
  const cost = usage?.cost ?? 0;
  const showCost = cost > 0 || (turn?.cost ?? 0) > 0;
  const compactions = usage?.compactions ?? 0;

  const color = level === 'critical' ? 'var(--accent-red)' : level === 'warn' ? 'var(--accent-yellow)' : 'var(--accent-primary)';

  return (
    <div role="group" aria-label="Contexto usado" className="mt-1 min-w-0 border-t border-[var(--border-subtle)] px-2 pb-1 pt-1.5 text-xs tabular-nums text-[var(--text-primary)]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex items-center gap-1.5 text-sm">
          <Gauge size={16} className="text-[var(--text-secondary)]" aria-hidden="true" />
          Contexto
        </span>
        {usage && (
          <span className="agent-context-tokens ml-auto text-[var(--text-secondary)]">
            {formatTokens(used)}{max ? ` / ${formatTokens(max)}` : ' tokens'}
          </span>
        )}
        {usage && max > 0 && (
          <span className="agent-context-percent font-medium" style={{ color: level === 'ok' ? undefined : color }}>{percent}</span>
        )}
      </div>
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
            <div className="h-full rounded-full" style={{ width: `${ratio * 100}%`, backgroundColor: color }} />
          </div>
          {thresholds && [thresholds.warn, thresholds.compact].map((mark, i) => mark < max && (
            <span key={i} aria-hidden="true" className={`absolute -top-0.5 h-2 w-px ${i ? 'bg-[var(--accent-red)]' : 'bg-[var(--accent-yellow)]'}`} style={{ left: `${(mark / max) * 100}%` }} />
          ))}
        </div>
      )}
      {compacting && <p role="status" className="mt-1 text-[var(--text-secondary)]">Compactando el contexto…</p>}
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
    </div>
  );
}
