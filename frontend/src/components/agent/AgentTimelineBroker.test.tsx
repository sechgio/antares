import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TemporaryGrants } from './AgentApprovalPrompt';
import { agentApi } from '../../api/agentApi';
import { ApprovalCard, MessageRow } from './AgentTimeline';

afterEach(cleanup);

it('ofrece reglas rápidas del canal desde la aprobación', () => {
  const onRule = vi.fn();
  const approval = {
    id: 'a1', session_id: 's', call_id: 'c', method: 'gdrive_upload', params: { draft: 'resumen.pdf' },
    status: 'pending' as const, created_at: 1, decided_at: null, channel: 'cloud' as const,
  };
  const { rerender } = render(<ApprovalCard busy={false} onDecide={vi.fn()} onRule={onRule} approval={approval} />);
  expect(screen.queryByText('Solo esta acción')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Permitir siempre este canal en esta conversación: Nube y conexiones' }));
  expect(onRule).toHaveBeenCalledWith('cloud', 'allow');
  fireEvent.click(screen.getByRole('button', { name: 'Bloquear este canal en esta conversación' }));
  expect(onRule).toHaveBeenCalledWith('cloud', 'deny');
  rerender(<ApprovalCard busy onDecide={vi.fn()} onRule={onRule} approval={approval} />);
  expect(screen.getByRole('button', { name: 'Permitir siempre este canal en esta conversación: Nube y conexiones' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Bloquear este canal en esta conversación' })).toBeDisabled();
});

it('distingue una sola escritura de la regla para archivos del chat', () => {
  const onDecide = vi.fn();
  const onRule = vi.fn();
  render(<ApprovalCard busy={false} onDecide={onDecide} onRule={onRule} approval={{
    id: 'a1', session_id: 's', call_id: 'c', method: 'fs_write',
    params: { path: 'progreso.txt', content: 'Borrador' },
    resources: [{ path: 'C:\\Trabajo\\progreso.txt' }],
    status: 'pending', created_at: 1, decided_at: null, channel: 'files',
  }} />);
  expect(screen.getByText('Archivo: C:\\Trabajo\\progreso.txt')).toBeVisible();
  expect(screen.queryByText('Ruta: progreso.txt')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar cambios' }));
  expect(onDecide).toHaveBeenCalledExactlyOnceWith('a1', true);
  expect(onRule).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Permitir archivos en este chat' }));
  expect(onRule).toHaveBeenCalledExactlyOnceWith('files', 'allow');
});

it.each(['terminal', 'other'] as const)('no ofrece permitir siempre en el canal %s', (channel) => {
  render(<ApprovalCard busy={false} onDecide={vi.fn()} onRule={vi.fn()} approval={{
    id: 'a1', session_id: 's', call_id: 'c', method: 'shell_run', params: { command: 'npm test' },
    status: 'pending', created_at: 1, decided_at: null, channel,
  }} />);
  expect(screen.queryByRole('button', { name: /Permitir siempre/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Bloquear este canal en esta conversación' })).toBeInTheDocument();
});

it('muestra el recibo del canal, la regla aplicada y deshace con el id durable', async () => {
  const onUndo = vi.fn().mockResolvedValue(undefined);
  render(<MessageRow onUndo={onUndo} msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'call-1', dispatch_id: 'call-1@task:t1', name: 'fs_write', params: {}, gated: true, status: 'done',
    result: '{"saved_path":"a.txt"}', channel: 'files', approval_source: 'rule', undo: { available: true, kind: 'delete' },
  }] }} />);
  expect(screen.getByText('Archivos')).toBeVisible();
  expect(screen.getByText('Permitido por regla')).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Deshacer/ })); });
  expect(onUndo).toHaveBeenCalledWith('call-1@task:t1');
});

it('declara no reversible un efecto sin copia previa', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'call-2', name: 'shell_run', params: { command: 'echo hola' }, gated: true, status: 'done',
    result: '{}', channel: 'terminal', approval_source: 'manual',
  }] }} />);
  expect(screen.getByText('Terminal')).toBeVisible();
  expect(screen.getByText('Permitido por ti')).toBeVisible();
  expect(screen.getByText(/No reversible/)).toBeVisible();
});

it('marca una escritura recuperada tras reiniciar y conserva su Undo', () => {
  render(<MessageRow onUndo={vi.fn().mockResolvedValue(undefined)} msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'rec', dispatch_id: 'rec@task:t', name: 'fs_write', params: {}, gated: true, status: 'done',
    result: '{"recovered":true}', channel: 'files', approval_source: 'manual', recovered: true,
    undo: { available: true, kind: 'restore' },
  }] }} />);
  expect(screen.getByText('Recuperado')).toBeVisible();
  expect(screen.getByRole('button', { name: /Deshacer/ })).toBeVisible();
});

it('no muestra recibo en lecturas sin efecto', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'read', name: 'fs_read', params: {}, gated: false, status: 'done', result: '{}', channel: 'files',
  }] }} />);
  expect(screen.queryByRole('group', { name: 'Recibo de la acción' })).not.toBeInTheDocument();
});

it('no duplica el recibo mientras la aprobación sigue pendiente', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'call-3', name: 'fs_write', params: {}, gated: true, status: 'pending', channel: 'files',
  }] }} />);
  expect(screen.queryByRole('group', { name: 'Recibo de la acción' })).not.toBeInTheDocument();
});

it('permite excluir un archivo y solo envía una decisión', () => {
  const decide = vi.fn();
  render(<ApprovalCard busy={false} onDecide={decide} approval={{
    id: 'a', session_id: 's', call_id: 'c1', method: 'fs_write', params: { path: 'a.txt', content: 'uno' },
    status: 'pending', created_at: 1, decided_at: null, channel: 'files',
    batch: [{ call_id: 'c2', resources: [{ path: 'b.txt' }], params: { content: 'dos' }, fingerprint: 'hash', risk: 'medium' }],
  }} />);
  expect(screen.getByText(/Riesgo medio/)).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox', { name: 'b.txt' }));
  const send = screen.getByRole('button', { name: /Revisar selección/ });
  fireEvent.click(send);
  fireEvent.click(send);
  expect(decide).toHaveBeenCalledExactlyOnceWith('a', true, { selected: ['c1'] });
});

it('revoca solo el permiso mostrado y deja de ofrecerlo al expirar', async () => {
  vi.useFakeTimers();
  const revoke = vi.spyOn(agentApi, 'agentTemporaryGrants').mockResolvedValue({ grants: [] });
  const refresh = vi.fn().mockResolvedValue(undefined);
  try {
    const grant = { method: 'fs_write', scope: 'C:/Proyecto', key: 'archivo', expires_at: Date.now() + 900000 };
    render(<TemporaryGrants sessionId="s1" grants={[grant]} refresh={refresh} />);
    expect(screen.getByText(/Expira a las/)).toBeVisible();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Revocar' })); });
    expect(revoke).toHaveBeenCalledExactlyOnceWith('s1', 'archivo');
    expect(refresh).toHaveBeenCalledOnce();
    act(() => { vi.advanceTimersByTime(900000); });
    expect(screen.getByText('Permiso vencido')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Revocar' })).toBeNull();
  } finally {
    revoke.mockRestore();
    vi.useRealTimers();
  }
});

it('envía el motivo opcional al rechazar', () => {
  const decide = vi.fn();
  render(<ApprovalCard busy={false} onDecide={decide} approval={{
    id: 'a', session_id: 's', call_id: 'c1', method: 'fs_write', params: { path: 'a.txt' },
    status: 'pending', created_at: 1, decided_at: null, channel: 'files',
  }} />);
  fireEvent.change(screen.getByLabelText(/Qué hacer/), { target: { value: 'Solo resume' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rechazar esta acción' }));
  expect(decide).toHaveBeenCalledExactlyOnceWith('a', false, { reason: 'Solo resume' });
});

it('muestra un solo estado al descartar el envío de un borrador', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'msg', name: 'mail_send', params: { draft_id: 'gmail:abc' }, gated: true, status: 'denied',
    result: 'El usuario rechazó esta acción.',
  }] }} />);
  expect(screen.getByText(/Envío descartado/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
});

it('la tarjeta de Slack revisa el canal y el texto sin dar permisos permanentes', () => {
  const decide = vi.fn();
  render(<ApprovalCard busy={false} onDecide={decide} approval={{
    id: 's', session_id: 'chat', call_id: 'call', method: 'slack_post', manual_only: true,
    params: { channel: 'C001', text: 'Hola' }, context: { account: 'Equipo' },
    status: 'pending', created_at: 1, decided_at: null, channel: 'mensajes',
  }} />);
  expect(screen.getByText(/Remitente · Equipo/)).toBeVisible();
  expect(screen.getByLabelText('Canal de Slack')).toHaveValue('C001');
  expect(screen.queryByRole('button', { name: /15 minutos/ })).toBeNull();
  fireEvent.change(screen.getByLabelText('Cuerpo'), { target: { value: 'Hola equipo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  expect(decide).toHaveBeenCalledExactlyOnceWith('s', true, { message: { channel: 'C001', text: 'Hola equipo' } });
});
