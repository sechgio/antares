import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import { FeedbackProvider, MemoryFeedback } from './MemoryFeedback';

const proposal = { id: 'p', message_id: 3, title: 'Formato', content: 'Chat A', status: 'proposal' as const };
const other = { ...proposal, id: 'q', content: 'Chat B' };

function conversation(sessionId: string, revision = '1') {
  return (
    <FeedbackProvider sessionId={sessionId} revision={revision}>
      <MemoryFeedback messageId={3} />
    </FeedbackProvider>
  );
}

function pendingDecision() {
  type Result = Awaited<ReturnType<typeof agentApi.agentMemoryFeedback>>;
  let resolve!: (value: Result) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Result>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it.each(['success', 'error'])('una decisión tardía en A no afecta la propuesta de B (%s)', async (outcome) => {
  const first = pendingDecision();
  vi.spyOn(agentApi, 'agentMemoryFeedback')
    .mockResolvedValueOnce({ cards: [proposal] })
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ cards: [other] });
  const { rerender } = render(conversation('a'));
  fireEvent.click(await screen.findByText('Guardar'));
  rerender(conversation('b'));
  await screen.findByText(other.content);
  await act(async () => {
    if (outcome === 'success') first.resolve({ cards: [] });
    else first.reject(new Error('Falló A'));
  });
  expect(screen.getByText(other.content)).toBeInTheDocument();
  expect(screen.getByText('Guardar')).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('mantiene la decisión de B en curso cuando termina el guardado de A', async () => {
  const first = pendingDecision();
  const second = pendingDecision();
  vi.spyOn(agentApi, 'agentMemoryFeedback')
    .mockResolvedValueOnce({ cards: [proposal] })
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ cards: [other] })
    .mockReturnValueOnce(second.promise);
  const { rerender } = render(conversation('a'));
  fireEvent.click(await screen.findByText('Guardar'));
  rerender(conversation('b'));
  await screen.findByText(other.content);
  const save = screen.getByText('Guardar');
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await act(async () => first.resolve({ cards: [] }));
  expect(screen.getByText('Guardar')).toBeDisabled();
  rerender(conversation('b', '2'));
  await act(async () => second.resolve({ cards: [{ ...other, status: 'saved' }] }));
  expect(screen.getByText('Deshacer')).toBeEnabled();
});

it('ignora respuestas de la primera visita al volver de B a A', async () => {
  const first = pendingDecision();
  vi.spyOn(agentApi, 'agentMemoryFeedback')
    .mockResolvedValueOnce({ cards: [proposal] })
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ cards: [other] })
    .mockResolvedValueOnce({ cards: [{ ...proposal, content: 'Nueva propuesta' }] });
  const { rerender } = render(conversation('a'));
  fireEvent.click(await screen.findByText('Guardar'));
  rerender(conversation('b'));
  await screen.findByText(other.content);
  rerender(conversation('a'));
  await act(async () => first.resolve({ cards: [] }));
  expect(screen.getByText('Nueva propuesta')).toBeInTheDocument();
});

it('ofrece la versión a reemplazar, confirma el guardado y permite deshacerlo', async () => {
  const row = { id: 'a', message_id: 3, title: 'Fechas', content: 'Siempre incluye el día' };
  const api = vi
    .spyOn(agentApi, 'agentMemoryFeedback')
    .mockResolvedValueOnce({ cards: [{ ...row, status: 'proposal', previous: 'Solo fecha' }] })
    .mockResolvedValueOnce({ cards: [{ ...row, status: 'saved' }] })
    .mockResolvedValueOnce({ cards: [] });
  render(
    <FeedbackProvider sessionId="s" revision="1">
      <MemoryFeedback messageId={3} />
    </FeedbackProvider>,
  );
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
