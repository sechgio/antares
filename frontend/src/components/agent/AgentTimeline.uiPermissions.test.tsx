import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApprovalCard } from './AgentTimeline';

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
