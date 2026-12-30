import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import { DialogProvider } from '../../hooks/useDialog';
import Dialog from '../ui/Dialog';
import AgentResultsDialog from './AgentResultsDialog';
import TaskResultCard from './TaskResultCard';
import { FilePreviewContext } from './filePreviewContext';
import DeliverableLibrary from './DeliverableLibrary';
import ProductivityPanel from './ProductivityPanel';

it('conserva salidas con el mismo nombre en carpetas diferentes y omite escrituras fallidas', () => {
  const preview = vi.fn();
  const write = (path: string) => ({
    id: path, name: 'fs_write', gated: true, params: {}, status: 'done' as const, result: JSON.stringify({ saved_path: path }),
  });
  const message = { ts: 9, role: 'assistant' as const, outcome: 'exito' as const, content: 'Guardado' };
  render(<FilePreviewContext.Provider value={preview}>
    <TaskResultCard message={message} messages={[{
      ts: 7, role: 'assistant', content: '', tool_calls: [
        write('C:/enero/resumen.xlsx'), write('C:/febrero/resumen.xlsx'),
        { ...write('C:/prueba.txt'), status: 'failed' },
      ],
    }, message]} />
  </FilePreviewContext.Provider>);
  expect(screen.queryByText('prueba.txt')).toBeNull();
  expect(screen.getAllByText('resumen.xlsx')).toHaveLength(2);
  fireEvent.click(screen.getByTitle('C:/febrero/resumen.xlsx'));
  expect(preview).toHaveBeenCalledWith('C:/febrero/resumen.xlsx');
});

it('revisa agente, skill y rutina antes de guardar y solo programa al activar', async () => {
  const onCreated = vi.fn();
  const newSession = vi.fn().mockResolvedValue('s');
  const profile = {
    name: 'Balances', instructions: 'Comprueba los totales.', description: 'Informe semanal',
    starter: '', id: 'p', created_at: 5, updated_at: 6, tools: [],
  };
  const definition = { name: 'balance', description: 'Suma las columnas', body: 'Abre Cursor y solicita permisos para leer los valores.' };
  const routine = { content: 'Revisa la hoja', cron: '0 8 * * 1' };
  const raw = JSON.stringify({
    format: 'antares-flow/v1',
    agent: { name: profile.name, instructions: profile.instructions, description: profile.description },
    skills: ['balance'], definitions: [definition], routines: [routine],
  });
  const id = '1'.repeat(24);
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({ skills: [], library: '', warnings: [], truncated: false });
  const create = vi.spyOn(agentApi, 'agentSkillCreate').mockResolvedValue({ skill: { id, ...definition } });
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile });
  const schedule = vi.spyOn(agentApi, 'agentTasksSave').mockResolvedValue({ scheduled: {
    id: 'task', session_id: 's', content: routine.content, due_at: 500, interval_ms: 0, status: 'pending', created_at: 4,
  } });
  render(<DialogProvider>
    <Dialog />
    <AgentResultsDialog panel="flows" close={vi.fn()} preview={vi.fn()} sessions={[]} profiles={[]} newSession={newSession} onCreated={onCreated} />
  </DialogProvider>);
  fireEvent.change(screen.getByLabelText('JSON del flujo'), { target: { value: raw } });
  fireEvent.click(screen.getByText('Revisar JSON'));
  expect(await screen.findByText(definition.body)).toBeVisible();
  expect(screen.getByRole('note')).toHaveTextContent('Cursor');
  expect(screen.getByRole('note')).toHaveTextContent('permisos');
  expect(create).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  try {
    const copy = screen.getByRole('button', { name: 'Copiar flujo revisado' });
    fireEvent.click(copy);
    const review = await screen.findByText(/El portapapeles incluirá/);
    expect(review).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Galería de flujos' })).toContainElement(review);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(copy).toBeEnabled());
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(copy);
    fireEvent.click(await screen.findByRole('button', { name: 'Copiar' }));
    expect(await screen.findByText('Copiado')).toBeVisible();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(JSON.parse(writeText.mock.calls[0][0])).toMatchObject({ definitions: [definition], routines: [routine] });
  } finally {
    vi.unstubAllGlobals();
  }
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText('Aprobar skills e importar sin permisos'));
  const activate = await screen.findByText('Activar rutina');
  expect(create).toHaveBeenCalledWith(definition);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    skill_ids: [id], flow_routines: [routine], tools: [], memory_scope: 'none',
  }));
  expect(schedule).not.toHaveBeenCalled();
  fireEvent.click(activate);
  expect(await screen.findByText('Activa')).toBeDisabled();
  expect(schedule).toHaveBeenCalledWith(expect.objectContaining({ session_id: 's', cron: routine.cron }));
  vi.restoreAllMocks();
});

it('busca por sesión y agente, y abre la carpeta o la vista previa del archivo elegido', () => {
  const preview = vi.fn();
  const reveal = vi.fn();
  const session = { provider: 'local', model: 'test', created_at: 1, updated_at: 2, last_error: null };
  const sessions = [
    { ...session, id: 's1', title: 'Noviembre', profile: { id: 'p', name: 'Oficina' } },
    { ...session, id: 's2', title: 'Viaje' },
  ];
  const files = [
    { id: '1', session_id: 's1', path: 'C:/ventas.xlsx', name: 'ventas.xlsx', size: 1200, modified_at: 10 },
    { id: '2', session_id: 's2', path: 'C:/itinerario.pdf', name: 'itinerario.pdf', size: 950, modified_at: 9 },
  ];
  render(<DeliverableLibrary sessions={sessions} files={files} preview={preview} reveal={reveal} />);
  fireEvent.click(screen.getByText('itinerario.pdf'));
  expect(preview).toHaveBeenCalledWith(files[1]);
  fireEvent.change(screen.getByLabelText('Buscar entregables'), { target: { value: 'oficina' } });
  expect(screen.queryByText('itinerario.pdf')).toBeNull();
  expect(screen.getByText(/Noviembre/)).toBeVisible();
  fireEvent.click(screen.getByText('Abrir carpeta'));
  expect(reveal).toHaveBeenCalledWith(files[0]);
});

it('estima el ahorro solo para éxitos, aplica el tope y permite retirarlo', async () => {
  const save = vi.fn();
  const sessions = [{ id: 's', title: 'Ventas', tasks_completed: 3, cost_usd: 1 }];
  render(<ProductivityPanel sessions={sessions} save={save} />);
  expect(screen.getByText('15 min')).toBeVisible();
  fireEvent.change(screen.getByLabelText(/Minutos ahorrados/), { target: { value: '3' } });
  expect(screen.getByText('9 min')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Tope USD'), { target: { value: '1' } });
  fireEvent.click(screen.getByText('Guardar'));
  expect(await screen.findByText(/Sesión detenida/)).toBeVisible();
  expect(save).toHaveBeenCalledWith('s', 1);
  fireEvent.click(screen.getByText('Quitar tope'));
  expect(save).toHaveBeenLastCalledWith('s', null);
  expect(await screen.findByDisplayValue('')).toBeVisible();
});
