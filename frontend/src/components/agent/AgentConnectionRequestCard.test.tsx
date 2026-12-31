import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AgentToolCall } from '../../api/agentApi';
import { connectionsApi, type ConnectionProviderSpec } from '../../api/connectionsApi';
import { AgentConnectionRequestCard, readConnectionRequest } from './AgentConnectionRequestCard';

const { listeners } = vi.hoisted(() => ({ listeners: [] as ((method: string, params?: unknown) => void)[] }));
vi.mock('../../api', () => ({
  onNotify: (listener: (method: string, params?: unknown) => void) => {
    listeners.push(listener);
    return () => {
      listeners.splice(listeners.indexOf(listener), 1);
    };
  },
}));

const call = (over: Partial<AgentToolCall>): AgentToolCall => ({
  id: 'c',
  name: 'connection_request',
  params: {},
  gated: false,
  status: 'done',
  ...over,
});

const notion = (connected: boolean): ConnectionProviderSpec => ({
  id: 'notion',
  label: 'Notion',
  description: '',
  docs: '',
  auth_type: 'mcp_oauth',
  requires_client_secret: false,
  scopes: [],
  redirect_hint: '',
  provider: 'notion',
  configured: true,
  connected,
});

beforeEach(() => vi.restoreAllMocks());

it('lee la petición del agente y los fallos por falta de conexión', () => {
  expect(
    readConnectionRequest(
      call({
        result: JSON.stringify({
          connection_request: { provider: 'notion', label: 'Notion', reason: 'Leer tus notas' },
        }),
      }),
    ),
  ).toEqual({ provider: 'notion', label: 'Notion', reason: 'Leer tus notas' });
  expect(
    readConnectionRequest(
      call({
        name: 'gdrive_search',
        status: 'failed',
        result: JSON.stringify({ error: 'Conecta', code: 'connection_required', provider: 'google' }),
      }),
    ),
  ).toEqual({ provider: 'google' });
  expect(readConnectionRequest(call({ name: 'gdrive_search', result: JSON.stringify({ error: 'otro' }) }))).toBeNull();
  expect(
    readConnectionRequest(call({ result: JSON.stringify({ connection_request: { provider: '../x' } }) })),
  ).toBeNull();
});

it('retira la confirmación si falla la consulta y permite reintentar', async () => {
  const providers = vi.spyOn(connectionsApi, 'connectionsProviders')
    .mockResolvedValue({ providers: [notion(true)], categories: [] });
  render(<AgentConnectionRequestCard request={{ provider: 'notion' }} onOpen={vi.fn()} onContinue={vi.fn()} />);
  expect(await screen.findByRole('button', { name: 'Continuar' })).toBeEnabled();
  providers.mockRejectedValueOnce(new Error('IPC'));
  act(() => listeners.forEach((listener) => listener('connections.changed', { provider: 'notion' })));
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo comprobar');
  expect(screen.queryByRole('button', { name: 'Continuar' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('button', { name: 'Continuar' })).toBeEnabled();
});

it('abre Complementos para conectar y, ya conectada, pide continuar una sola vez', async () => {
  const providers = vi
    .spyOn(connectionsApi, 'connectionsProviders')
    .mockResolvedValue({ providers: [{ ...notion(false), description: 'Consultar páginas', scopes: ['pages.read'] }], categories: [] });
  const onOpen = vi.fn();
  const onContinue = vi.fn();
  render(
    <AgentConnectionRequestCard
      request={{ provider: 'notion', reason: 'Leer tus notas' }}
      onOpen={onOpen}
      onContinue={onContinue}
    />,
  );
  expect(await screen.findByText(/Consultar páginas/)).toBeVisible();
  expect(screen.getByText(/pages.read/)).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: 'Conectar' }));
  expect(onOpen).toHaveBeenCalledWith('notion');
  expect(screen.getByText('Leer tus notas')).toBeInTheDocument();

  providers.mockResolvedValue({ providers: [notion(true)], categories: [] });
  act(() => listeners.forEach((listener) => listener('connections.changed', { provider: 'notion' })));
  const button = await screen.findByRole('button', { name: 'Continuar' });
  expect(screen.getByText('Ya conecté Notion. Continúa con la tarea.')).toBeVisible();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(onContinue).toHaveBeenCalledTimes(1);
  expect(onContinue).toHaveBeenCalledWith('Ya conecté Notion. Continúa con la tarea.');
  expect(screen.getByRole('button', { name: /Enviado/ })).toBeDisabled();
});

it('pide renovar aunque el catálogo aún indique que la cuenta está conectada', async () => {
  vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({ providers: [notion(true)], categories: [] });
  const onOpen = vi.fn();
  const onContinue = vi.fn();
  render(<AgentConnectionRequestCard request={{ provider: 'notion', reauthorize: true }} onOpen={onOpen} onContinue={onContinue} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Reconectar' }));
  expect(onOpen).toHaveBeenCalledWith('notion');
  expect(screen.queryByRole('button', { name: 'Continuar' })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Ya renové' }));
  expect(onContinue).toHaveBeenCalledOnce();
  act(() => listeners.forEach((listener) => listener('connections.changed', { provider: 'notion', connected: true })));
  expect(await screen.findByRole('button', { name: 'Enviado' })).toBeDisabled();
});
