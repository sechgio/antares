import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentTask } from '../../api/agentApi';
import FieldReportRoutine from './FieldReportRoutine';

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));

afterEach(() => vi.restoreAllMocks());

it('bloquea la configuración hasta poder verificar el estado de los informes', async () => {
  vi.spyOn(agentApi, 'agentTasksList').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ tasks: [], queues: [] });
  render(<FieldReportRoutine sessionId="chat" workspace={null} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo comprobar la revisión');
  expect(screen.queryByText('Elegir carpeta')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText('Elegir carpeta')).toBeVisible();
});

it('pide carpeta, ensayo y confirmación aun cuando la muestra esté limpia', async () => {
  const folder = 'C:/fixture/informes';
  const trial: AgentTask = {
    id: 'trial',
    session_id: 'chat',
    kind: 'queue',
    content: 'Ensayo',
    status: 'delivered',
    interval_ms: 0,
    due_at: 0,
    created_at: 1,
    procedure_trial: {
      id: 'field_report',
      version: 1,
      title: 'Revisor de informes de campo',
      field_report: { folder },
    },
    output: 'Sin novedad\nPDF de muestra. Comprobado: Responsable (página 1).',
    runs: [{ id: 'run', status: 'delivered', noop: true, at: 1, due_at: 1 }],
  };
  const routine: AgentTask = {
    id: 'routine',
    session_id: 'chat',
    content: 'Revisor de informes de campo',
    status: 'pending',
    interval_ms: 0,
    due_at: 0,
    created_at: 2,
    field_report: { folder, version: 1 },
  };
  let tasks: AgentTask[] = [];
  vi.spyOn(agentApi, 'agentTasksList').mockImplementation(async () => ({ tasks, queues: [] }));
  vi.spyOn(agentApi, 'agentWorkspaceSelect').mockResolvedValue({ workspace: folder });
  vi.spyOn(agentApi, 'agentFieldReportTrial').mockImplementation(async () => {
    tasks = [trial];
    return { scheduled: trial };
  });
  const verify = vi.spyOn(agentApi, 'agentTasksVerify').mockImplementation(async () => {
    tasks = [{ ...trial, runs: trial.runs?.map((run) => ({ ...run, verified_at: 2 })) }];
    return { verified: true, id: trial.id };
  });
  const save = vi.spyOn(agentApi, 'agentTasksSave').mockImplementation(async () => {
    tasks = [...tasks, routine];
    return { scheduled: routine };
  });
  const cancel = vi.spyOn(agentApi, 'agentTasksCancel').mockImplementation(async () => {
    tasks = tasks.filter((task) => task.id !== routine.id);
    return { cancelled: true, id: routine.id };
  });

  render(<FieldReportRoutine sessionId="chat" workspace={null} />);
  expect(screen.getByRole('button', { name: 'Elegir PDF y ensayar' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Elegir carpeta' }));
  const sample = screen.getByRole('button', { name: 'Elegir PDF y ensayar' });
  await waitFor(() => expect(sample).toBeEnabled());
  fireEvent.click(sample);
  const confirm = await screen.findByRole('button', { name: 'Confirmar ensayo v1' });
  expect(screen.getByText(/Sin novedad/)).toHaveTextContent('Responsable (página 1)');
  expect(screen.queryByRole('button', { name: 'Activar rutina' })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  const activate = await screen.findByRole('button', { name: 'Activar rutina' });
  expect(verify).toHaveBeenCalledWith('trial', 'run');
  fireEvent.click(activate);
  await screen.findByText('Rutina activa');
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ session_id: 'chat', trial_id: 'trial' }));
  fireEvent.click(screen.getByRole('button', { name: 'Desactivar' }));
  await waitFor(() => expect(screen.queryByText('Rutina activa')).toBeNull());
  expect(cancel).toHaveBeenCalledWith('routine');
});
