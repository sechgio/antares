import { useCallback, useEffect, useState } from 'react';
import template from '../../../../shared/agent-field-report.json';
import { agentApi, type AgentTask } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';

export default function FieldReportRoutine({ sessionId, workspace }: { sessionId: string; workspace: string | null }) {
  const { addToast } = useToast();
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [folder, setFolder] = useState(workspace);
  const [busy, setBusy] = useState(false);
  const trial = tasks
    .filter((task) => task.procedure_trial?.id === template.id)
    .sort((a, b) => b.created_at - a.created_at)[0];
  const active = tasks.find((task) => task.kind !== 'queue' && task.field_report && task.status === 'pending');
  const run = trial?.runs?.slice(-1)[0];
  const current =
    trial?.procedure_trial?.version === template.version && trial.procedure_trial.field_report?.folder === folder;
  const waiting = trial?.status === 'pending' || trial?.status === 'delivering';

  const [loadFailed, setLoadFailed] = useState(false);
  const loadTasks = useCallback(async function refreshReports() {
    try {
      const result = await agentApi.agentTasksList(sessionId);
      setTasks(result.tasks);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [sessionId]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEffect(() => setFolder(workspace), [workspace]);

  useEffect(() => {
    if (!waiting || loadFailed) return;
    const timer = setInterval(() => void loadTasks(), 1000);
    return () => clearInterval(timer);
  }, [waiting, loadFailed, loadTasks]);

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      await loadTasks();
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo configurar la revisión de informes'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (loadFailed) return (
    <div role="alert">
      No se pudo comprobar la revisión de informes de campo.
      <Button size="sm" variant="ghost" onClick={() => void loadTasks()}>Reintentar</Button>
    </div>
  );
  return (
    <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] px-2 py-2 text-sm">
      <p className="font-medium text-[var(--text-primary)]">Revisión de informes de campo</p>
      <p className="text-[var(--text-secondary)]">
        PDF nuevos o modificados · Página {template.requirements.page} · {template.requirements.fields.join(', ')}
      </p>
      {folder && <p className="break-all text-[var(--text-secondary)]">{folder}</p>}
      {active ? (
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span>
            {active.field_report?.version === template.version && active.field_report.folder === folder
              ? 'Rutina activa'
              : 'Cambió la carpeta o el procedimiento. Desactiva la rutina y vuelve a ensayar.'}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void act(() => agentApi.agentTasksCancel(active.id))}
          >
            Desactivar
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || waiting}
              onClick={() =>
                void act(async () => setFolder((await agentApi.agentWorkspaceSelect(sessionId)).workspace))
              }
            >
              Elegir carpeta
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!folder || busy || waiting}
              onClick={() => void act(() => agentApi.agentFieldReportTrial(sessionId))}
            >
              Elegir PDF y ensayar
            </Button>
          </div>
          {waiting && <p role="status">Ensayo en cola…</p>}
          {trial?.output && (
            <p className="whitespace-pre-wrap break-words text-[var(--text-secondary)]">
              Ensayo v{trial.procedure_trial?.version}
              {'\n'}
              {trial.output}
            </p>
          )}
          {current &&
            trial &&
            run?.id &&
            run.status === 'delivered' &&
            (run.verified_at ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void act(() =>
                    agentApi.agentTasksSave({
                      session_id: sessionId,
                      content: template.title,
                      trial_id: trial.id,
                    }),
                  )
                }
              >
                Activar rutina
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void act(() => agentApi.agentTasksVerify(trial.id, run.id))}
              >
                Confirmar ensayo v{template.version}
              </Button>
            ))}
        </>
      )}
    </div>
  );
}
