import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import type { AgentHandoff } from '../../api/agentHandoff';
import AgentHandoffs from './AgentHandoffs';

it('responde y muestra el resultado en la misma tarjeta y permite confirmar la revisión', async () => {
  const request = vi.spyOn(agentApi, 'agentHandoff');
  request.mockResolvedValue({ accepted: true });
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
  const view = (items: AgentHandoff[]) => <AgentHandoffs origin="origin" items={items} refresh={refresh} />;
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
  expect(within(card).getByText('Leer el PDF')).toBeVisible();
  expect(within(card).queryByRole('button', { name: 'Leer el PDF' })).not.toBeInTheDocument();
  fireEvent.click(within(card).getByRole('button', { name: 'Confirmar revisión' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(request).toHaveBeenLastCalledWith({ session_id: 'origin', step_id: 'check', action: 'respond', confirm: true });
  request.mockRestore();
});
