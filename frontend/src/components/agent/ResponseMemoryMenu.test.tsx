import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { agentApi, type AgentMemoryConsultation, type AgentMemoryItem } from '../../api/agentApi';
import ResponseMemoryMenu from './ResponseMemoryMenu';

test('consulta bajo demanda y corrige la versión vigente desde una respuesta histórica', async () => {
  const current: AgentMemoryItem = {
    id: 'a',
    kind: 'fact',
    title: 'Informe norte',
    content: 'Plantilla N-2',
    status: 'active',
    reason: null,
    version: 2,
    updated_at: 10,
    confidence: 'confirmed',
    versions: [],
    source: { kind: 'user' },
  };
  const historic: AgentMemoryConsultation = {
    id: 'a',
    title: 'Informe norte',
    version: 1,
    scope: 'bot',
    via: 'context',
    confidence: 'inferred',
    text: 'Plantilla N-1',
    message_origin: { session_id: 'origin', message_id: '42' },
    current,
  };
  const api = vi.spyOn(agentApi, 'agentMemoryConsulted');
  api.mockResolvedValueOnce({
    items: [
      historic,
      { ...historic, via: 'search' },
      { id: 'gone', version: 3, via: 'search', confidence: 'confirmed' },
    ],
  });
  api.mockResolvedValueOnce({
    items: [historic, { ...historic, via: 'search' }].map((row) => ({
      ...row,
      current: { ...current, version: 3, content: 'Plantilla N-3' },
    })),
  });
  const onOrigin = vi.fn();
  render(<ResponseMemoryMenu sessionId="chat" messageId={7} onOrigin={onOrigin} />);
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de la respuesta' }));
  fireEvent.click(screen.getByRole('button', { name: 'Memoria consultada' }));
  expect(await screen.findAllByText('Plantilla N-1')).toHaveLength(2);
  expect(screen.getByText(/Recuerdo no disponible/)).toBeInTheDocument();
  expect(screen.getByText(/Bot · Inferido · Contexto del turno/)).toBeInTheDocument();
  const contextRow = screen.getByText(/Bot · Inferido · Contexto del turno/).closest('li');
  if (!contextRow) throw new Error('Falta la fila de contexto');
  fireEvent.click(within(contextRow).getByRole('button', { name: 'Corregir' }));
  expect(screen.getAllByRole('textbox', { name: 'Corregir Informe norte' })).toHaveLength(1);
  fireEvent.change(screen.getByRole('textbox', { name: 'Corregir Informe norte' }), {
    target: { value: 'Plantilla N-3' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar corrección' }));
  expect(api).toHaveBeenLastCalledWith('chat', 7, { id: 'a', version: 2, action: 'edit', content: 'Plantilla N-3' });
  await waitFor(() =>
    expect(screen.queryByRole('textbox', { name: 'Corregir Informe norte' })).not.toBeInTheDocument(),
  );
  expect(screen.getAllByRole('button', { name: 'Corregir' })).toHaveLength(2);
  expect(screen.getAllByText('Plantilla N-1')).toHaveLength(2);
  fireEvent.click(within(contextRow).getByRole('button', { name: 'Abrir mensaje de origen' }));
  expect(onOrigin).toHaveBeenCalledWith('origin', 42);
  api.mockRestore();
});
