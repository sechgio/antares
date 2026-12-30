import type { SkillVersion } from '../../api/agentApi';
import Button from '../ui/Button';

const origins = {
  user: 'Usuario',
  repetition: 'Sugerencia por repetición',
  corrections: 'Sugerencia por correcciones',
};
const minimum = 3;

function rate({ metrics }: SkillVersion) {
  if (!metrics?.uses) return '—';
  return (metrics.successes / metrics.uses).toLocaleString('es-PE', { style: 'percent', maximumFractionDigits: 1 });
}

function comparison(current: SkillVersion, previous: SkillVersion) {
  const a = current.metrics;
  const b = previous.metrics;
  if (!a || !b || Math.min(a.uses, b.uses) < minimum)
    return `La comparación requiere al menos ${minimum} usos de cada versión.`;
  const delta = a.successes / a.uses - b.successes / b.uses;
  if (!delta) return `La tasa de éxito se mantuvo en ${rate(current)}.`;
  const change = `La tasa de éxito ${delta > 0 ? 'mejoró' : 'empeoró'} del ${rate(previous)} al ${rate(current)}.`;
  return delta < 0 && previous.body !== undefined
    ? change + ` Considera volver a la versión ${previous.number}.`
    : change;
}

function Stats({ version }: { version: SkillVersion }) {
  const { metrics } = version;
  if (!metrics) return <p className="text-xs text-[var(--text-muted)]">Métricas no disponibles</p>;
  const values = [
    ['Usos', metrics.uses],
    ['Éxito', rate(version)],
    ['Correcciones', metrics.corrections],
    ['Tokens medios', metrics.measured ? Math.round(metrics.tokens / metrics.measured).toLocaleString('es-PE') : '—'],
  ];
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-2 tabular-nums">
      {values.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-[var(--text-muted)]">{label}</dt>
          <dd className="font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

interface Props {
  versions: SkillVersion[];
  restore: (version: SkillVersion) => void;
}

export default function SkillHistory({ versions, restore }: Props) {
  const [current, previous, ...older] = [...versions].reverse();
  if (!current) return null;
  function row(version: SkillVersion) {
    const { number, approved_at, restored_from, evidence_ids } = version;
    return (
      <section key={number} aria-label={`Versión ${number}`} className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-medium">
              Versión {number}
              {version === current && ' · Actual'}
            </h4>
            <p className="text-xs text-[var(--text-muted)]">
              {origins[version.origin]}
              {restored_from && ` · Restaurada desde la versión ${restored_from}`}
              {approved_at &&
                ' · ' + new Date(approved_at).toLocaleString('es-PE', { dateStyle: 'medium', timeStyle: 'short' })}
            </p>
          </div>
          {version.body !== undefined && version.description && (
            <Button size="sm" variant="secondary" onClick={() => restore(version)}>
              Restaurar versión {number}
            </Button>
          )}
        </div>
        <Stats version={version} />
        {!!evidence_ids?.length && (
          <details className="break-all text-xs text-[var(--text-muted)]">
            <summary className="cursor-pointer">Evidencia de la versión {number}</summary>
            {evidence_ids.join(' · ')}
          </details>
        )}
      </section>
    );
  }
  return (
    <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-3 text-sm">
      {row(current)}
      {previous && (
        <>
          <p>{comparison(current, previous)}</p>
          <details>
            <summary className="cursor-pointer font-medium">Historial de versiones</summary>
            <div className="mt-3 space-y-4">{[previous, ...older].map(row)}</div>
          </details>
        </>
      )}
    </div>
  );
}
