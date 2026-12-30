import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import { FeedbackProvider, MemoryFeedback } from './MemoryFeedback';

it('ofrece la versión a reemplazar, confirma el guardado y permite deshacerlo', async () => {
  const row = { id: 'a', message_id: 3, title: 'Fechas', content: 'Siempre incluye el día' };
  const api = vi.spyOn(agentApi, 'agentMemoryFeedback')
    .mockResolvedValueOnce({ cards: [{ ...row, status: 'proposal', previous: 'Solo fecha' }] })
    .mockResolvedValueOnce({ cards: [{ ...row, status: 'saved' }] })
    .mockResolvedValueOnce({ cards: [] });
  render(<FeedbackProvider sessionId="s" revision="1"><MemoryFeedback messageId={3} /></FeedbackProvider>);
  await screen.findByText('¿Guardo esto para próximas conversaciones?');
  expect(screen.getByText(/Solo fecha/)).toBeInTheDocument();
  expect(screen.getByText('Solo esta vez')).toBeEnabled();
  expect(screen.getByText('No volver a proponer')).toBeEnabled();
  fireEvent.click(screen.getByText('Guardar'));
  await screen.findByText('Memoria actualizada');
  expect(api).toHaveBeenCalledWith('s', 'a', 'save');
  fireEvent.click(screen.getByText('Deshacer'));
  await screen.findByText('Cambio deshecho');
  expect(api).toHaveBeenCalledWith('s', 'a', 'undo');
  expect(screen.queryByText(row.content)).toBeNull();
});
