import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import ToolPermissions from './ToolPermissions';

afterEach(() => vi.restoreAllMocks());

it('muestra la herencia, aplica el mínimo y guarda solo las reglas elegidas', async () => {
  const onSave = vi.fn().mockResolvedValue(true);
  const permission = { group: 'computer', channel: 'files', base: 'blocked', rule: 'deny', manual: false } as const;
  vi.spyOn(agentApi, 'agentToolsList').mockResolvedValue({
    tools: [
      { name: 'fs_write', kind: 'backend', gated: true, permission },
      {
        name: 'shell_run',
        kind: 'backend',
        gated: true,
        permission: { group: 'computer', channel: 'terminal', base: 'always_allow', manual: true },
      },
    ],
  });
  render(<ToolPermissions sessionId="s" rules={[]} disabled={false} onSave={onSave} onClose={vi.fn()} />);
  const file = await screen.findByRole('combobox', { name: 'fs_write' });
  expect(screen.getByText(/Bloqueada · Canal/)).toBeVisible();
  fireEvent.change(screen.getByRole('combobox', { name: 'Permiso del módulo' }), { target: { value: 'auto_review' } });
  expect(screen.getByText(/Auto-revisión · Módulo/)).toBeVisible();
  const terminal = screen.getByRole('combobox', { name: 'shell_run' });
  expect(within(terminal).getByRole('option', { name: 'Permitir siempre' })).toBeDisabled();
  expect(screen.getByText(/Pedir aprobación · Módulo/)).toBeVisible();
  fireEvent.change(file, { target: { value: 'blocked' } });
  expect(screen.getByText(/Bloqueada · Herramienta/)).toBeVisible();
  fireEvent.change(file, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  expect(onSave).toHaveBeenCalledWith([{ scope: 'module', target: 'computer', level: 'auto_review' }]);
});
