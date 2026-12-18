import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentInboxItem } from '../../api/agentApi';
import { AgentNeedsYou, AgentSuggestions, useAgentInbox } from './AgentNeedsYou';
import { onFailure } from '../../utils/notifyFailure';

const listeners = new Set<(method: string, params: unknown) => void>();
beforeEach(() => {
  listeners.clear();
  vi.spyOn(window.electronAPI, 'onNotify').mockImplementation((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  });
});
afterEach(() => vi.restoreAllMocks());

it('avisa si falla la bandeja y borra el aviso al recuperar la conexión', async () => {
  vi.spyOn(agentApi, 'agentInboxList').mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ needs_you: [], suggestions: [] });
  const { result } = renderHook(useAgentInbox);
  await waitFor(() => expect(result.current.inboxError).toMatch(/bandeja/));
  await act(() => result.current.refresh());
  expect(result.current.inboxError).toBeNull();
});

function Conversation({ onOpen }: { onOpen: (id: string, target?: AgentInboxItem['target']) => void }) {
  const { needs_you, suggestions, dismiss } = useAgentInbox();
  return (
    <>
      <AgentNeedsYou decisions={needs_you} focus={null} onOpen={onOpen} />
      <AgentSuggestions suggestions={suggestions} onDismiss={dismiss} />
    </>
  );
}

it('abre el chat cuando la decisión no tiene enlace preciso y permite descartar una propuesta', async () => {
  vi.spyOn(agentApi, 'agentInboxList').mockResolvedValue({
    needs_you: [{ id: 'w1', number: 1, title: 'Cierre', ask: '¿Qué mes?', recommended: 'Enero', session_id: 'chat-1' }],
    suggestions: [
      { id: 's1', title: 'Quitar un clic', why: 'El filtro ya está en la página', ask: '¿Lo dejo propuesto?' },
    ],
  });
  const dismiss = vi.spyOn(agentApi, 'agentSuggestionDismiss').mockResolvedValue({ dismissed: true, id: 's1' });
  const open = vi.fn();
  render(<Conversation onOpen={open} />);
  expect(await screen.findByRole('region', { name: 'Te necesita' })).toBeVisible();
  expect(screen.getByText('¿Qué mes?')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir chat' }));
  expect(open).toHaveBeenCalledWith('chat-1', undefined);
  fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
  expect(dismiss).toHaveBeenCalledWith('s1');
  expect(screen.queryByText('Quitar un clic')).not.toBeInTheDocument();
});

it('avisa y restaura la propuesta si el descarte falla', async () => {
  vi.spyOn(agentApi, 'agentInboxList').mockResolvedValue({
    needs_you: [],
    suggestions: [{ id: 's1', title: 'Revisar', why: 'Pendiente', ask: '¿Revisar?' }],
  });
  vi.spyOn(agentApi, 'agentSuggestionDismiss').mockRejectedValue(new Error('offline'));
  const notice = vi.fn();
  const unsubscribe = onFailure(notice);
  try {
    render(<Conversation onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Descartar' }));
    await waitFor(() => expect(notice).toHaveBeenCalledWith(expect.stringMatching(/descartar/)));
    expect(await screen.findByRole('button', { name: 'Descartar' })).toBeEnabled();
  } finally {
    unsubscribe();
  }
});

it('incorpora y retira una decisión en la misma vista, con su destino exacto', async () => {
  let decisions: AgentInboxItem[] = [];
  const list = vi.spyOn(agentApi, 'agentInboxList').mockImplementation(async () => ({ needs_you: decisions, suggestions: [] }));
  const open = vi.fn();
  render(<Conversation onOpen={open} />);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('region', { name: 'Te necesita' })).toBeNull();
  decisions = [{
    id: 'w2', number: 2, title: 'Informe pendiente', ask: '¿Pedimos corregir la ubicación?',
    owner_name: 'Revisor de campo', options: ['Solicitar corrección', 'Revisar el PDF'],
    recommended: 'Solicitar corrección', session_id: 'chat-2',
    target: { kind: 'file', resource: 'C:/fixture/informe.pdf', page: 1 },
  }];
  const change = () => { for (const listener of listeners) listener('agent.changed', { inbox: true }); };
  await act(async () => change());
  expect(await screen.findByText('¿Pedimos corregir la ubicación?')).toBeVisible();
  expect(screen.getByText(/Responsable.*Revisor de campo/)).toBeVisible();
  expect(screen.getByText('Revisar el PDF')).toBeVisible();
  expect(screen.getByText(/Recomendada.*Solicitar corrección/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Abrir evidencia/ }));
  expect(open).toHaveBeenCalledWith('chat-2', decisions[0].target);
  decisions = [];
  await act(async () => change());
  await waitFor(() => expect(screen.queryByText('Informe pendiente')).toBeNull());
});
