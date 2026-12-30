import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { agentApi, type ConsultedMemory } from '../../api/agentApi';
import { MemoryNavigation } from './MemoryOrigin';
import { ToastProvider } from '../../hooks/useToast';
import AssistantAnswer from './AssistantAnswer';

it('consulta la entrada de la respuesta, corrige la versión actual y permite olvidarla', async () => {
  const visit = vi.fn();
  const row: ConsultedMemory = {
    id: 'aaaabbbbcccc',
    version: 1,
    via: 'context',
    confidence: 'inferred',
    title: 'Color',
    text: 'Azul',
    message_origin: { session_id: 'origen', message_id: '14' },
    current: {
      id: 'aaaabbbbcccc',
      status: 'active',
      version: 2,
      kind: 'fact',
      title: 'Color',
      content: 'Rojo',
      source: { kind: 'user' },
      versions: [],
      updated_at: 2,
      reason: null,
    },
  };
  const api = vi
    .spyOn(agentApi, 'agentMemoryConsulted')
    .mockResolvedValueOnce({ items: [row] })
    .mockResolvedValueOnce({ items: [{ ...row, current: { ...row.current!, version: 3, content: 'Verde' } }] })
    .mockResolvedValueOnce({ items: [{ ...row, current: { ...row.current!, version: 3, status: 'disabled' } }] });
  render(
    <ToastProvider>
      <MemoryNavigation value={{ session: 'chat', visit }}>
        <AssistantAnswer text="Respuesta" messageId={73} feedbackId={900} />
      </MemoryNavigation>
    </ToastProvider>,
  );
  fireEvent.click(screen.getByLabelText('Opciones de la respuesta'));
  fireEvent.click(screen.getByText('Memoria usada'));
  expect(await screen.findByText('Color · v1')).toBeVisible();
  expect(api).toHaveBeenCalledWith('chat', 73);
  expect(screen.getByText(/Inferido/)).toBeVisible();
  fireEvent.click(screen.getByText('Corregir'));
  fireEvent.change(screen.getByLabelText('Corrección'), { target: { value: 'Verde' } });
  fireEvent.click(screen.getByText('Guardar corrección'));
  fireEvent.click(await screen.findByText('Olvidar'));
  expect(api).toHaveBeenCalledWith('chat', 73, { id: row.id, action: 'edit', content: 'Verde', version: 2 });
  expect(api).toHaveBeenCalledWith('chat', 73, { id: row.id, action: 'disable', version: 3 });
  expect(await screen.findByText('Fuera de uso')).toBeVisible();
  fireEvent.click(screen.getByText('Mensaje 14 · chat origen'));
  expect(visit).toHaveBeenCalledWith('origen', 14);
});
