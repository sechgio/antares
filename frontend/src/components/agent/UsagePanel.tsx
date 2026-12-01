import { useEffect, useId, useState } from 'react';
import { Download, X } from 'lucide-react';
import { agentApi, type AgentDailyUsage, type AgentProfile } from '../../api/agentApi';
import { arrayBufferToBase64 } from '../../utils/bytesToBase64';
import { downloadBase64Blob } from '../../utils/pdfAssets';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import ThemedSelect from '../ui/ThemedSelect';
import { formatCost } from './ContextUsage';

const ALL = '*';
const integer = new Intl.NumberFormat('es-PE');

function exportCsv(rows: AgentDailyUsage[]) {
  const csv = [
    'dia,bot_id,rutina_id,tokens,costo_usd,tokens_sin_tarifa',
    ...rows.map((row) =>
      [row.day, row.profile_id, row.routine_id, row.tokens, row.cost_usd?.toFixed(9) ?? '', row.unpriced_tokens]
        .map((value) => `"${String(value).replaceAll('"', '""')}"`)
        .join(','),
    ),
  ].join('\r\n');
  const bytes = new TextEncoder().encode(csv);
  downloadBase64Blob(arrayBufferToBase64(bytes.buffer), 'uso-bots.csv', 'text/csv;charset=utf-8');
}

export default function UsagePanel({
  profiles,
  onClose,
  onConfigure,
}: {
  profiles: AgentProfile[];
  onClose: () => void;
  onConfigure: (profile: AgentProfile) => void;
}) {
  const titleId = useId();
  const [result, setResult] = useState<{ rows: AgentDailyUsage[] } | { error: true } | null>(null);
  const [routineNames, setRoutineNames] = useState<Map<string, string>>(new Map());
  const [profileId, setProfileId] = useState(ALL);
  const [routineId, setRoutineId] = useState(ALL);
  useEffect(() => {
    let active = true;
    void agentApi
      .agentUsageList()
      .then(
        async (usage) => {
          if (!active) return;
          setResult(usage);
          if (usage.rows.some((row) => row.routine_id)) {
            const { tasks } = await agentApi.agentTasksList();
            if (active) setRoutineNames(new Map(tasks.map((task) => [task.id, task.content.trim().slice(0, 80)])));
          }
        },
        () => {
          if (active) setResult({ error: true });
        },
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const allRows = result && 'rows' in result ? result.rows : [];
  const profileNames = new Map(profiles.map((profile) => [profile.id, profile.name]));
  const profileName = (id: string) => (id ? (profileNames.get(id) ?? `Bot · ${id}`) : 'Antares');
  const routineName = (id: string) => (id ? routineNames.get(id) || id : 'Sin rutina');
  const rows = allRows.filter(
    (row) => (profileId === ALL || row.profile_id === profileId) && (routineId === ALL || row.routine_id === routineId),
  );
  const visibleProfile = profiles.find((profile) => profile.id === profileId);
  const tokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  const unpriced = rows.reduce((sum, row) => sum + row.unpriced_tokens, 0);
  const cost = rows.reduce((sum, row) => sum + (row.cost_usd ?? 0), 0);
  const error = result && 'error' in result;

  return (
    <DialogSurface
      portal
      onClose={onClose}
      labelledBy={titleId}
      className="flex max-h-[85vh] max-w-4xl flex-col gap-4 p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id={titleId} className="text-md font-semibold">
            Uso y costo
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">Últimos 30 días · Costo estimado en USD</p>
        </div>
        <Button size="sm" variant="ghost" aria-label="Cerrar uso y costo" onClick={onClose}>
          <X size={16} />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ThemedSelect
          aria-label="Filtrar por Bot"
          className="sm:w-44"
          value={profileId}
          onChange={setProfileId}
          options={[
            { value: ALL, label: 'Todos los Bots' },
            ...[...new Set([...profileNames.keys(), ...allRows.map((row) => row.profile_id)])].map((id) => ({
              value: id,
              label: profileName(id),
            })),
          ]}
        />
        <ThemedSelect
          aria-label="Filtrar por rutina"
          className="sm:w-56"
          value={routineId}
          onChange={setRoutineId}
          options={[
            { value: ALL, label: 'Todas las rutinas' },
            ...[...new Set(allRows.map((row) => row.routine_id))].map((id) => ({ value: id, label: routineName(id) })),
          ]}
        />
        {visibleProfile && (
          <Button variant="ghost" size="sm" onClick={() => onConfigure(visibleProfile)}>
            Configurar presupuesto
          </Button>
        )}
        <Button
          className="ml-auto"
          variant="secondary"
          size="sm"
          disabled={!rows.length}
          onClick={() => exportCsv(rows)}
        >
          <Download size={14} /> Exportar CSV
        </Button>
      </div>
      {rows.length ? (
        <>
          <p className="text-base tabular-nums">
            <strong>{integer.format(tokens)} tokens</strong> · {tokens === unpriced ? 'Sin tarifa' : formatCost(cost)}
            {unpriced > 0 && (
              <span className="text-[var(--text-secondary)]"> · {integer.format(unpriced)} tokens sin tarifa</span>
            )}
          </p>
          <div className="custom-scrollbar min-h-0 overflow-auto rounded-lg border border-[var(--border-subtle)]">
            <table className="w-full min-w-[39rem] table-fixed text-left text-base">
              <thead className="sticky top-0 bg-[var(--bg-surface)] text-sm text-[var(--text-secondary)]">
                <tr>
                  <th scope="col" className="w-28 px-3 py-2">
                    Día
                  </th>
                  <th scope="col" className="w-44 px-3 py-2">
                    Bot
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Rutina
                  </th>
                  <th scope="col" className="w-24 px-3 py-2 text-right">
                    Tokens
                  </th>
                  <th scope="col" className="w-32 px-3 py-2 text-right">
                    Costo (USD)
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={JSON.stringify([row.day, row.profile_id, row.routine_id])}
                    className="border-t border-[var(--border-subtle)]"
                  >
                    <td className="px-3 py-2 tabular-nums">{row.day}</td>
                    <td className="truncate px-3 py-2" title={profileName(row.profile_id)}>
                      {profileName(row.profile_id)}
                    </td>
                    <td className="truncate px-3 py-2" title={routineName(row.routine_id)}>
                      {routineName(row.routine_id)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{integer.format(row.tokens)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {row.cost_usd === null ? 'Sin tarifa' : formatCost(row.cost_usd)}
                      {row.cost_usd !== null && row.unpriced_tokens > 0 && (
                        <small className="block text-[var(--text-secondary)]">Parcial</small>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="py-5 text-base text-[var(--text-secondary)]" role={error ? 'alert' : 'status'}>
          {error
            ? 'No se pudo cargar el uso.'
            : !result
              ? 'Cargando uso…'
              : 'No hay uso registrado para esta selección.'}
        </p>
      )}
    </DialogSurface>
  );
}
