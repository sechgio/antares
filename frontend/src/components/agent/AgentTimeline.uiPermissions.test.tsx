import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApprovalCard } from './AgentTimeline';

it('una revisión manual mantiene visibles los riesgos y solo transmite el motivo al rechazar', () => {
  const decide = vi.fn();
  render(<ApprovalCard busy={false} onRule={vi.fn()} onDecide={decide} approval={{
    id: 'manual', session_id: 's', call_id: 'c', method: 'web_click', manual_only: true,
    status: 'pending', created_at: 1, decided_at: null, temporary_scope: 'local',
    params: { url: 'https://example.org', text: 'Confirmar', x: 0, y: 3 },
    context: { domain: 'example.org', policy_blocked: false, computer: { app: 'Browser' } },
    security_review: { verdict: 'caution', reason: 'Comprobar origen' },
  }} />);
  expect(screen.getByText('Punto: (0, 3)')).toBeVisible();
  expect(screen.getByText('Texto: Confirmar')).toBeVisible();
  expect(screen.getByText(/Comprobar origen/)).toBeVisible();
  expect(screen.queryByText(/Siempre esta app|Permitir siempre|Permitir durante/)).toBeNull();
  fireEvent.change(screen.getByLabelText('Qué hacer en su lugar'), { target: { value: '  Revisa primero  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rechazar esta acción' }));
  expect(decide).toHaveBeenCalledExactlyOnceWith('manual', false, { reason: 'Revisa primero' });
});

it.each([true, false])('muestra el contexto y decide una vez con permiso de app %s', grant => {
  const decide = vi.fn();
  render(<ApprovalCard busy={false} onDecide={decide} approval={{
    id: 'approval-ui', session_id: 'session', call_id: 'call', method: 'cua_click',
    params: { pid: 42, window_id: 7, element_token: 's00000001:3' }, status: 'pending', created_at: 1, decided_at: null,
    context: { computer: { app: 'notepad.exe', window: 'Sin título - Bloc de notas', element: 'Edit «Búsqueda»' } },
  }} />);
  expect(screen.getByText('Aplicación: notepad.exe')).toBeInTheDocument();
  expect(screen.getByText('Ventana: Sin título - Bloc de notas')).toBeInTheDocument();
  expect(screen.getByText('Elemento: Edit «Búsqueda»')).toBeInTheDocument();
  const app = screen.getByRole('button', { name: /Permitir esta acción y las siguientes sobre notepad.exe/ });
  const once = screen.getByRole('button', { name: 'Revisar y confirmar' });
  fireEvent.click(grant ? app : once);
  fireEvent.click(grant ? once : app);
  if (grant) expect(decide).toHaveBeenCalledExactlyOnceWith('approval-ui', true, { grantApp: true });
  else expect(decide).toHaveBeenCalledExactlyOnceWith('approval-ui', true);
});
