import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentSession } from '../../api/agentApi';
import AgentPendingInbox from './AgentPendingInbox';
import { AgentNeedsYou, useAgentInbox } from './AgentNeedsYou';

vi.mock('../../api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/core')>()),
  onNotify: () => () => {},
}));
afterEach(() => vi.restoreAllMocks());

const sessions: AgentSession[] = ['Oficina', 'Ventas'].map((title) => ({
  id: title,
  title,
  provider: 'test',
  model: 'test',
  created_at: 1,
  updated_at: 1,
  last_error: null,
}));

it('actualiza el total, distingue un error de una bandeja vacía y abre todas las tareas', async () => {
  const tasks = vi.fn();
  vi.spyOn(agentApi, 'agentInboxList')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({
      needs_you: [],
      suggestions: [],
      pending: [{ id: 'q', session_id: 'Ventas', label: 'Pregunta', detail: '¿Qué periodo?' }],
    })
    .mockResolvedValue({ needs_you: [], suggestions: [], pending: [] });
  render(<AgentPendingInbox sessions={sessions} onOpen={vi.fn()} onTasks={tasks} />);
  fireEvent.click(screen.getByRole('button', { name: 'Pendiente de ti' }));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByText('No hay decisiones pendientes.')).toBeNull();
  const refresh = screen.getByRole('button', { name: 'Actualizar pendientes' });
  fireEvent.click(refresh);
  expect(await screen.findByRole('list', { name: '1 pendiente' })).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(refresh);
  expect(await screen.findByText('No hay decisiones pendientes.')).toBeVisible();
  expect(screen.queryByRole('list')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ver todas las tareas' }));
  expect(tasks).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('permite responder y reanudar rutinas sin salir de la lista', async () => {
  const respond = vi.spyOn(agentApi, 'agentTasksRespond').mockResolvedValue({ answered: true, id: 'a' });
  const resume = vi.spyOn(agentApi, 'agentTasksPause').mockResolvedValue({ id: 'b', paused: false });
  const paused = {
    id: '2',
    session_id: 'Ventas',
    task_id: 'b',
    label: 'Rutina pausada',
    detail: 'Pedidos',
    can_resume: true,
  };
  vi.spyOn(agentApi, 'agentInboxList')
    .mockResolvedValueOnce({
      needs_you: [],
      suggestions: [],
      pending: [
        {
          id: '1',
          session_id: 'Ventas',
          task_id: 'a',
          label: 'Pregunta de la rutina',
          detail: 'Informe',
          question: '¿Qué mes?',
        },
        paused,
      ],
    })
    .mockResolvedValueOnce({ needs_you: [], suggestions: [], pending: [paused] })
    .mockResolvedValue({ needs_you: [], suggestions: [], pending: [] });
  render(<AgentPendingInbox sessions={sessions} onOpen={vi.fn()} onTasks={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Pendiente de ti' }));
  const reply = await screen.findByRole('button', { name: 'Responder' });
  expect(reply).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Respuesta para el encargo' }), { target: { value: 'Mayo' } });
  fireEvent.click(reply);
  expect(await screen.findByRole('list', { name: '1 pendiente' })).toBeVisible();
  expect(respond).toHaveBeenCalledWith('a', 'Mayo');
  fireEvent.click(screen.getByRole('button', { name: 'Reanudar rutina' }));
  expect(await screen.findByText('No hay decisiones pendientes.')).toBeVisible();
  expect(resume).toHaveBeenCalledWith('b', false);
});

it('conserva el siguiente paso del correo en la bandeja y en Te necesita', async () => {
  const detail = 'No se envió el correo. Revisa el borrador y elige Enviar o Descartar.';
  vi.spyOn(agentApi, 'agentInboxList').mockResolvedValue({
    needs_you: [],
    suggestions: [],
    pending: [{ id: 'approval-a', session_id: 'Oficina', label: 'Aprobación', detail, method: 'mail_send' }],
  });
  const open = vi.fn();
  function NeedsYou() {
    const inbox = useAgentInbox();
    return <AgentNeedsYou decisions={inbox.needs_you} focus={null} onOpen={open} />;
  }
  const { unmount } = render(<NeedsYou />);
  expect(await screen.findByText(detail)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir chat' }));
  expect(open).toHaveBeenCalledWith('Oficina', undefined);
  unmount();
  render(<AgentPendingInbox sessions={sessions} onOpen={open} onTasks={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Pendiente de ti' }));
  expect(await screen.findByText(detail)).toBeVisible();
});

it('deja la verificación genérica en la bandeja y conserva los avisos concretos en el chat', async () => {
  const detail = 'Falta comprobar el resultado en el destino solicitado.';
  vi.spyOn(agentApi, 'agentInboxList').mockResolvedValue({
    needs_you: [],
    suggestions: [],
    pending: [
      { id: 'result-Oficina-1', session_id: 'Oficina', label: 'Requiere acción', detail },
      { id: 'result-Ventas-2', session_id: 'Ventas', label: 'Requiere acción', detail: 'Falta validar el total' },
    ],
  });
  function NeedsYou() {
    const inbox = useAgentInbox();
    return <AgentNeedsYou decisions={inbox.needs_you} focus={null} onOpen={vi.fn()} />;
  }
  const { unmount } = render(<NeedsYou />);
  expect(await screen.findByText('Falta validar el total')).toBeVisible();
  expect(screen.queryByText(detail)).toBeNull();
  unmount();
  render(<AgentPendingInbox sessions={sessions} onOpen={vi.fn()} onTasks={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Pendiente de ti' }));
  expect(await screen.findByText(detail)).toBeVisible();
});

it('agrupa una aprobación, preguntas y resultados de dos chats y una rutina', async () => {
  const open = vi.fn();
  vi.spyOn(agentApi, 'agentInboxList').mockResolvedValue({
    needs_you: [],
    suggestions: [],
    briefs: [
      { id: 'bo', session_id: 'Oficina', kind: 'brief', at: 100, text: 'Terminó el inventario' },
      { id: 'bv', session_id: 'Ventas', kind: 'brief', at: 200, text: 'Revisó pedidos' },
    ],
    pending: [
      { id: 'approval-a', session_id: 'Oficina', label: 'Aprobación', detail: 'fs_write', method: 'fs_write' },
      { id: 'q', session_id: 'Ventas', label: 'Pregunta', detail: '¿Qué periodo?' },
      { id: 'r', session_id: 'Ventas', label: 'Requiere acción', detail: 'Falta validar el total' },
      {
        id: 't',
        session_id: 'Oficina',
        task_id: 'r',
        label: 'Pregunta de la rutina',
        detail: 'Revisar pedidos',
        question: '¿Usar el último archivo?',
      },
    ],
  });
  render(<AgentPendingInbox sessions={sessions} onOpen={open} onTasks={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Pendiente de ti' }));
  expect(await screen.findByText('Escribir un archivo')).toBeVisible();
  expect(screen.getByRole('list', { name: '4 pendientes' })).toBeVisible();
  expect(screen.getByText('¿Qué periodo?')).toBeVisible();
  expect(screen.getByText('Falta validar el total')).toBeVisible();
  expect(screen.getByText(/Usar el último archivo/)).toBeVisible();
  expect(agentApi.agentInboxList).toHaveBeenCalledWith(true);
  fireEvent.click(screen.getByText(/Resumen diario/));
  expect(screen.getByText('Terminó el inventario')).toBeVisible();
  expect(screen.getByText('Revisó pedidos')).toBeVisible();
  fireEvent.click(screen.getAllByRole('button', { name: 'Abrir chat' })[0]);
  expect(open).toHaveBeenCalledWith('Oficina', undefined);
  expect(screen.queryByRole('dialog')).toBeNull();
});
