import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AgentMessage, AgentSession } from '../../api/agentApi';
import ConversationMenu from './ConversationMenu';

const session: AgentSession = { id: 's1', title: 'Cierre', provider: 'p', model: 'm', created_at: 1, updated_at: 1, last_error: null };
const messages: AgentMessage[] = [
  { role: 'user', content: 'Genera el informe', ts: 1 },
  { role: 'tool_result', content: '{"ok":true}', ts: 2 },
  { role: 'assistant', content: 'Listo', ts: 3 },
];

it.each([false, true])('informa del resultado real del portapapeles, disponible = %s', async (available) => {
  const onCopied = vi.fn();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: available ? { writeText } : undefined });
  try {
    render(<ConversationMenu session={session} messages={messages} view="normal" onView={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onCopied={onCopied} />);
    fireEvent.click(screen.getByLabelText('Opciones de la conversación'));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Copiar conversación/ })); });
    expect(onCopied).toHaveBeenCalledExactlyOnceWith(available);
    if (available) {
      expect(writeText).toHaveBeenCalledExactlyOnceWith('# Cierre\n\nTú:\nGenera el informe\n\nAgente:\nListo');
    }
  } finally {
    vi.unstubAllGlobals();
  }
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

it('renombra una sola vez, devuelve el foco y permite eliminar desde el mismo menú', async () => {
  const request = Promise.withResolvers<undefined>();
  const onRename = vi.fn(() => request.promise);
  const onDelete = vi.fn();
  render(<ConversationMenu session={session} messages={messages} view="normal" onView={vi.fn()} onRename={onRename} onDelete={onDelete} onCopied={vi.fn()} />);
  const trigger = screen.getByLabelText('Opciones de la conversación');
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('menuitem', { name: /Renombrar/ }));
  fireEvent.change(screen.getByLabelText('Nuevo nombre de la conversación'), { target: { value: '  Marzo  ' } });
  const submit = screen.getByRole('button', { name: 'Guardar' });
  submit.focus();
  fireEvent.click(submit);
  fireEvent.submit(submit.closest('form')!);
  expect(onRename).toHaveBeenCalledExactlyOnceWith('Marzo');
  expect(submit).toHaveFocus();
  expect(submit).toHaveAttribute('aria-busy', 'true');
  await act(async () => request.resolve(undefined));
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
  expect(onDelete).toHaveBeenCalledOnce();
});

it('compacta desde el menú y lo cierra', () => {
  const onCompact = vi.fn();
  render(<ConversationMenu session={session} messages={messages} view="normal" onView={vi.fn()}
    onRename={vi.fn()} onDelete={vi.fn()} onCopied={vi.fn()} onCompact={onCompact} />);
  fireEvent.click(screen.getByLabelText('Opciones de la conversación'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Compactar contexto' }));
  expect(onCompact).toHaveBeenCalledOnce();
  expect(screen.queryByRole('menu')).toBeNull();
});
