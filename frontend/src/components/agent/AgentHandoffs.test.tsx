import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { agentApi, type AgentPlan } from '../../api/agentApi';
import type { AgentHandoff } from '../../api/agentHandoff';
import AgentHandoffs from './AgentHandoffs';

it('envía el identificador del Bot seleccionado desde el paso', async () => {
  const request = vi.spyOn(agentApi, 'agentHandoff');
  request.mockResolvedValue({ accepted: true });
  const plan: AgentPlan = {
    goal: 'Revisar el informe',
    steps: [{ id: 'check', title: 'Leer el PDF', status: 'pending' }],
  };
  render(
    <AgentHandoffs
      origin="origin"
      plan={plan}
      running={false}
      evidenceAction={undefined}
      profiles={[
        { id: 'bot-original', name: 'Revisor renombrado', description: '', instructions: '', starter: '', tools: null },
      ]}
      sessions={[]}
      items={[]}
      refresh={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Plan en pausa/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Asignar Leer el PDF a un Bot' }));
  fireEvent.click(screen.getByRole('button', { name: 'Bot responsable' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Revisor renombrado' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Entregable y criterio' }), {
    target: { value: 'Citar las páginas' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Asignar paso' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledExactlyOnceWith({
      session_id: 'origin',
      step_id: 'check',
      action: 'assign',
      bot_id: 'bot-original',
      deliverable: 'Citar las páginas',
      references: [],
      review: false,
    }),
  );
  request.mockRestore();
});

it('responde y muestra el resultado en la misma tarjeta sin cerrar el plan', async () => {
  const request = vi.spyOn(agentApi, 'agentHandoff');
  request.mockResolvedValue({ accepted: true });
  const plan: AgentPlan = {
    goal: 'Revisar el informe',
    steps: [{ id: 'check', title: 'Leer el PDF', status: 'pending' }],
  };
  const item: AgentHandoff = {
    step_id: 'check',
    bot: 'Revisor',
    task: 'Leer el PDF',
    deliverable: 'Citar las páginas',
    status: 'delivered',
    round: 1,
    started: true,
    question: '¿Qué edición reviso?',
  };
  const refresh = vi.fn();
  const view = (items: AgentHandoff[]) => (
    <AgentHandoffs
      origin="origin"
      plan={plan}
      running={false}
      evidenceAction={undefined}
      profiles={[]}
      sessions={[]}
      files={[]}
      items={items}
      refresh={refresh}
    />
  );
  const { rerender } = render(view([item]));
  const card = screen.getByRole('article', { name: 'Traspaso a Revisor' });
  expect(within(card).getByRole('status')).toHaveTextContent('Te necesita');
  fireEvent.change(within(card).getByRole('textbox', { name: 'Respuesta a Revisor' }), {
    target: { value: 'La edición 2' },
  });
  fireEvent.click(within(card).getByRole('button', { name: 'Responder' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledExactlyOnceWith({
    session_id: 'origin',
    step_id: 'check',
    action: 'respond',
    response: 'La edición 2',
    round: 1,
  });

  rerender(view([{ ...item, question: undefined, result: 'Falta la firma (pág. 2)', review: 'pending' }]));
  expect(screen.getByRole('article', { name: 'Traspaso a Revisor' })).toBe(card);
  expect(within(card).getByText('Falta la firma (pág. 2)')).toBeVisible();
  expect(within(card).getByText('Pendiente de tu revisión')).toBeVisible();
  expect(screen.getByText('Plan en pausa')).toBeVisible();
  fireEvent.click(within(card).getByRole('button', { name: 'Leer el PDF' }));
  expect(document.getElementById('agent-plan-step-check')).toHaveFocus();
  request.mockRestore();
});
