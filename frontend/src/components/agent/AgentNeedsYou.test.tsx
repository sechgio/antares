import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import { AgentNeedsYou } from './AgentNeedsYou';

it('muestra lo que te necesita y descarta una propuesta', async () => {
  vi.spyOn(agentApi, 'agentInboxList').mockResolvedValue({
    needs_you: [{ id: 'w1', number: 1, title: 'Cierre', ask: '¿Qué mes?', recommended: 'Enero', session_id: 'chat-1' }],
    suggestions: [
      { id: 's1', title: 'Quitar un clic', why: 'El filtro ya está en la página', ask: '¿Lo dejo propuesto?' },
    ],
  });
  const dismiss = vi.spyOn(agentApi, 'agentSuggestionDismiss').mockResolvedValue({ dismissed: true, id: 's1' });
  const open = vi.fn();
  render(<AgentNeedsYou onOpen={open} />);
  expect(await screen.findByRole('region', { name: 'Te necesita' })).toBeVisible();
  expect(screen.getByText('¿Qué mes?')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir chat' }));
  expect(open).toHaveBeenCalledWith('chat-1');
  fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
  expect(dismiss).toHaveBeenCalledWith('s1');
  expect(screen.queryByText('Quitar un clic')).not.toBeInTheDocument();
});
