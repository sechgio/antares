import { useState } from 'react';
import { agentApi, type AgentProfile, type AgentSessionMetrics as SessionMetrics } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { FailureHistory } from './FailureCases';

type SaveLimit = (id: string, value: number | null) => Promise<void>;
const currency = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });

type LimitProps = { id: string; current?: number; cost?: number | null; label: string; save: SaveLimit };

function LimitControl({ id, current, cost, label, save }: LimitProps) {
  const [limit, setLimit] = useState(current?.toString() ?? '');
  const [saved, setSaved] = useState(limit);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const apply = async (value: string) => {
    setBusy(true);
    setError('');
    try {
      await save(id, value === '' ? null : Number(value));
      setLimit(value);
      setSaved(value);
    } catch (err) {
      setError(errorMessage(err, 'No se pudo guardar el tope.'));
    } finally {
      setBusy(false);
    }
  };
  const blocked = cost !== undefined && saved && (cost === null || cost >= Number(saved));
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">
          {label}
          <Input
            type="number"
            min="0"
            step="any"
            placeholder="Sin tope"
            value={limit}
            className="w-28"
            disabled={busy}
            onChange={(event) => setLimit(event.target.value)}
          />
        </label>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || limit === saved || !(Number(limit) > 0)}
          onClick={() => void apply(limit)}
        >
          Guardar
        </Button>
        {saved && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void apply('')}>
            Quitar tope
          </Button>
        )}
      </div>
      <p role="status" className="text-xs text-[var(--text-secondary)]">
        {blocked
          ? 'Sesión detenida por el tope de gasto.'
          : saved && 'Tope guardado · ' + currency.format(Number(saved))}
      </p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function SessionCost({ session, save }: { session: SessionMetrics; save: SaveLimit }) {
  return (
    <li className="space-y-2 border-t border-[var(--border-subtle)] py-3">
      <div className="flex flex-wrap justify-between gap-1">
        <h3 className="min-w-0 break-words font-semibold">{session.title}</h3>
        <span className="tabular-nums">
          {session.cost_usd === null ? 'Costo desconocido' : currency.format(session.cost_usd)}
        </span>
      </div>
      <p className="text-xs text-[var(--text-secondary)]">
        {session.profile?.name || 'Personal'} · Completadas {session.tasks_completed}
      </p>
      <LimitControl
        id={session.id}
        label="Tope USD"
        current={session.spend_limit_usd}
        cost={session.cost_usd}
        save={save}
      />
    </li>
  );
}

type Props = {
  sessions: SessionMetrics[];
  save: SaveLimit;
  profiles?: AgentProfile[];
  onSaved?: (profile: AgentProfile) => void;
};

export default function ProductivityPanel({ sessions, save, profiles = [], onSaved }: Props) {
  const saveDaily: SaveLimit = async (id, daily_usd) => {
    const current = (await agentApi.agentProfilesList()).profiles.find((profile) => profile.id === id);
    if (!current) throw new Error('El agente ya no está disponible.');
    const { name, description, instructions, starter, tools } = current;
    const { profile } = await agentApi.agentProfileSave({
      id,
      name,
      description,
      instructions,
      starter,
      tools,
      daily_usd,
    });
    if ((profile.daily_usd ?? null) !== daily_usd) throw new Error('No se pudo confirmar el nuevo tope.');
    onSaved?.(profile);
  };
  const [minutes, setMinutes] = useState('5');
  const count = sessions.reduce((sum, session) => sum + session.tasks_completed, 0);
  return (
    <div className="space-y-3 text-sm">
      <div className="grid grid-cols-2 gap-2 rounded-xl bg-[var(--bg-base)] p-3">
        <div>
          <strong className="block text-xl tabular-nums">{count}</strong>Tareas completadas
        </div>
        <div>
          <strong className="block text-xl tabular-nums">{Math.round(count * Number(minutes))} min</strong>Ahorro
          estimado
        </div>
      </div>
      <label className="flex flex-wrap items-center gap-2">
        Minutos ahorrados por tarea
        <Input
          type="number"
          className="w-20"
          value={minutes}
          min={0}
          max={1440}
          onChange={(event) => {
            const value = event.target.value;
            if (Number(value) >= 0 && Number(value) <= 1440) setMinutes(value);
          }}
        />
      </label>
      <p className="text-xs text-[var(--text-secondary)]">
        Solo se cuentan resultados con éxito. El costo se estima con el uso del modelo. El tope se comprueba antes de
        cada solicitud. La última puede superar el importe.
      </p>
      {profiles.length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer font-semibold">Topes diarios por agente en USD</summary>
          <p className="text-xs">El límite se comparte entre todas las sesiones del agente y se reinicia mañana.</p>
          {profiles.map((profile) => (
            <LimitControl
              key={profile.id}
              id={profile.id}
              label={profile.name}
              current={profile.daily_usd}
              save={saveDaily}
            />
          ))}
        </details>
      )}
      {!sessions.length && <p>Aún no hay sesiones para mostrar.</p>}
      <FailureHistory />
      <ul>
        {sessions.map((session) => (
          <SessionCost key={session.id} session={session} save={save} />
        ))}
      </ul>
    </div>
  );
}
