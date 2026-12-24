import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AgentMessage, AgentSession } from '../../api/agentApi';
import ConversationMenu, { conversationText } from './ConversationMenu';

const session: AgentSession = { id: 's1', title: 'Cierre', provider: 'p', model: 'm', created_at: 1, updated_at: 1, last_error: null };
const messages: AgentMessage[] = [
  { role: 'user', content: 'Genera el informe', ts: 1 },
  { role: 'tool_result', content: '{"ok":true}', ts: 2 },
  { role: 'assistant', content: 'Listo', ts: 3 },
];

it('copia la conversación como texto legible sin resultados internos de herramientas', () => {
  expect(conversationText('Cierre', messages)).toBe('# Cierre\n\nTú:\nGenera el informe\n\nAgente:\nListo');
});

it.each([false, true])('informa del resultado real del portapapeles, disponible = %s', async (available) => {
  const onCopied = vi.fn();
  vi.stubGlobal('navigator', { clipboard: available ? { writeText: vi.fn().mockResolvedValue(undefined) } : undefined });
  try {
    render(<ConversationMenu session={session} messages={messages} view="normal" onView={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onCopied={onCopied} />);
    fireEvent.click(screen.getByLabelText('Opciones de la conversación'));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Copiar conversación/ })); });
    expect(onCopied).toHaveBeenCalledWith(available);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('renombra desde el menú y elimina sin pasos extra', async () => {
  const onRename = vi.fn().mockResolvedValue(undefined);
  const onDelete = vi.fn();
  render(<ConversationMenu session={session} messages={messages} view="normal" onView={vi.fn()} onRename={onRename} onDelete={onDelete} onCopied={vi.fn()} />);
  fireEvent.click(screen.getByLabelText('Opciones de la conversación'));
  fireEvent.click(screen.getByRole('menuitem', { name: /Renombrar/ }));
  fireEvent.change(screen.getByLabelText('Nuevo nombre de la conversación'), { target: { value: '  Marzo  ' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(onRename).toHaveBeenCalledWith('Marzo');
  fireEvent.click(screen.getByLabelText('Opciones de la conversación'));
  fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
  expect(onDelete).toHaveBeenCalledOnce();
});

it('cambia la vista del chat desde el menú y marca la activa', () => {
  const onView = vi.fn();
  render(<ConversationMenu session={session} messages={messages} view="thinking" onView={onView} onRename={vi.fn()} onDelete={vi.fn()} onCopied={vi.fn()} />);
  fireEvent.click(screen.getByLabelText('Opciones de la conversación'));
  expect(screen.getByRole('menuitemradio', { name: /Pensamiento/ })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('menuitemradio', { name: /Normal/ })).toHaveAttribute('aria-checked', 'false');
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Detallado/ }));
  expect(onView).toHaveBeenCalledWith('verbose');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('activa el modo incógnito desde el menú de la conversación', async () => {
  const onIncognito = vi.fn().mockResolvedValue(undefined);
  render(<ConversationMenu session={session} messages={messages} view="normal" onView={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onCopied={vi.fn()} onIncognito={onIncognito} />);
  fireEvent.click(screen.getByLabelText('Opciones de la conversación'));
  const toggle = screen.getByRole('menuitemcheckbox', { name: /Modo incógnito/ });
  expect(toggle).toHaveAttribute('aria-checked', 'false');
  await act(async () => { fireEvent.click(toggle); });
  expect(onIncognito).toHaveBeenCalledWith(true);
});

it('bloquea el reenvío al renombrar y devuelve el foco al terminar', async () => {
  const request = Promise.withResolvers<undefined>();
  const onRename = vi.fn(() => request.promise);
  render(<ConversationMenu session={session} messages={messages} view="normal" onView={vi.fn()} onRename={onRename} onDelete={vi.fn()} onCopied={vi.fn()} />);
  const trigger = screen.getByLabelText('Opciones de la conversación');
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('menuitem', { name: /Renombrar/ }));
  const submit = screen.getByRole('button', { name: 'Guardar' });
  submit.focus();
  fireEvent.click(submit);
  fireEvent.submit(submit.closest('form')!);
  expect(onRename).toHaveBeenCalledOnce();
  expect(submit).toHaveFocus();
  expect(submit).toHaveAttribute('aria-busy', 'true');
  await act(async () => request.resolve(undefined));
  expect(trigger).toHaveFocus();
});
