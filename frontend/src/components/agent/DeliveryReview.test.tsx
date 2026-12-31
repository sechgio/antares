import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import { ToastProvider } from '../../hooks/useToast';
import { PagePanel } from './PageFrame';
import { RevisionControls } from './RevisionControls';
import SpreadsheetGrid from './SpreadsheetGrid';
import { TurnTabs } from './TurnTabs';
import { FileSessionContext, FilePreviewContext } from './filePreviewContext';
import MessageMarkdown from './MessageMarkdown';

afterEach(() => {
  vi.restoreAllMocks();
});

it('restaura una revisión exacta de un archivo que solo devuelve el detalle', async () => {
  const request = { session_id: 's1', artifact_id: 'file', file_index: 0 };
  const saved = vi.fn();
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async (params) => {
    if (params.action === 'versions') return { revisions: [{ revision: 4, parent_revision: null }] };
    if (params.action === 'restore') return { restored: 1 };
    return { detail: params.action === 'revision_detail' && params.revision === 4 ? 'Inicial' : 'Actual' };
  });
  render(<RevisionControls request={request} onSaved={saved} />);
  fireEvent.click(screen.getByText('Versiones y edición'));
  fireEvent.click(await screen.findByText('Comparar v4'));
  fireEvent.click(await screen.findByText('Restaurar v4'));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(action).toHaveBeenLastCalledWith({ ...request, action: 'restore', revision: 4 });
});

it('no presenta un historial incompleto como una lista vacía', async () => {
  vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async (request) =>
    request.action === 'versions' ? {} : { url: 'http://127.0.0.1/page', markdown: '# Informe', sha256: 'h1' },
  );
  render(
    <ToastProvider>
      <PagePanel sessionId="s1" props={{ title: 'Notas', artifact_id: 'doc', sha256: 'h1' }} />
    </ToastProvider>,
  );
  fireEvent.click(await screen.findByText('Versiones y edición'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/historial/i);
  expect(screen.queryByRole('textbox', { name: 'Editar Markdown' })).toBeNull();
});

it('muestra la página Markdown y conserva la edición si se adelanta otra revisión', async () => {
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async (request) => {
    if (request.action === 'versions') return { revisions: [{ revision: 1, parent_revision: null }] };
    if (request.action === 'save_markdown') throw new Error('La página cambió');
    return { url: 'http://127.0.0.1/page', markdown: '# Informe', sha256: 'h1' };
  });
  render(
    <ToastProvider>
      <PagePanel sessionId="s1" props={{ title: 'Notas', artifact_id: 'doc', sha256: 'h1' }} />
    </ToastProvider>,
  );
  expect(await screen.findByRole('heading', { name: 'Informe' })).toBeVisible();
  fireEvent.click(screen.getByText('Versiones y edición'));
  const editor = await screen.findByRole('textbox', { name: 'Editar Markdown' });
  fireEvent.change(editor, { target: { value: '# Informe corregido' } });
  fireEvent.click(screen.getByText('Guardar nueva versión'));
  expect(await screen.findByRole('alert')).toHaveTextContent('La página cambió');
  expect(editor).toHaveValue('# Informe corregido');
  expect(action).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'save_markdown', sha256: 'h1', markdown: '# Informe corregido' }),
  );
});

it('verifica nombres y enlaces locales en la sesión antes de ofrecer la vista previa', async () => {
  vi.spyOn(agentApi, 'agentFileInfo').mockResolvedValue({
    files: [
      { resource: 'real.xlsx', exists: true, name: 'real.xlsx', size: 23, mtime_ms: 1 },
      { resource: 'ejemplo.xlsx', exists: false },
    ],
  });
  const preview = vi.fn();
  render(
    <FileSessionContext.Provider value="chat">
      <FilePreviewContext.Provider value={preview}>
        <MessageMarkdown text="real.xlsx y ejemplo.xlsx. [Entrega](sandbox:/mnt/data/real.xlsx) y [ejemplo.xlsx](attachment:ejemplo.xlsx)" />
      </FilePreviewContext.Provider>
    </FileSessionContext.Provider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Previsualizar real.xlsx' }));
  fireEvent.click(screen.getByRole('button', { name: 'Previsualizar Entrega' }));
  expect(preview.mock.calls).toEqual([['real.xlsx'], ['real.xlsx']]);
  expect(screen.queryByRole('button', { name: /ejemplo/ })).toBeNull();
  expect(screen.queryByText(/attachment:|sandbox:/)).toBeNull();
});

it('selecciona un rango y copia la fórmula pendiente de cálculo', () => {
  const first = {
    sheets: ['Datos'],
    sheet: 0,
    page: 0,
    pages: 1,
    total_rows: 1,
    total_columns: 2,
    rows: [['Este', '=1+2']],
    row_start: 1,
    truncated: false,
    uncalculated: [[1, 1] as [number, number]],
  };
  render(<SpreadsheetGrid first={first} loadPage={async () => first} />);
  expect(screen.getByRole('status')).toHaveTextContent('valor calculado');
  const cell = screen.getByText('Este');
  fireEvent.mouseDown(cell);
  fireEvent.mouseDown(screen.getByText('=1+2'), { shiftKey: true });
  const setData = vi.fn();
  fireEvent.copy(cell, { clipboardData: { setData } });
  expect(setData).toHaveBeenCalledWith('text/plain', 'Este\t=1+2');
});

it('permite revisar el plan, los archivos y los cambios sin incluir otro turno', async () => {
  render(
    <ToastProvider>
      <TurnTabs
        sessionId="s"
        refresh={vi.fn()}
        artifacts={[]}
        messages={[
          { ts: 1, role: 'user', content: 'Plan anterior' },
          {
            ts: 2,
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a',
                name: 'task_plan',
                params: { steps: [{ title: 'Anterior', status: 'done' }] },
                gated: false,
                status: 'done',
              },
            ],
          },
          { ts: 3, role: 'user', content: 'Analiza' },
          {
            ts: 4,
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'b',
                name: 'task_plan',
                params: { steps: [{ title: 'Comprobar', status: 'in_progress' }] },
                gated: false,
                status: 'done',
              },
            ],
          },
        ]}
      />
    </ToastProvider>,
  );
  expect(screen.getByText('Comprobar')).toBeVisible();
  expect(screen.queryByText('Anterior')).toBeNull();
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Plan' }), { key: 'ArrowRight' });
  await waitFor(() => expect(screen.getByText('Sin archivos en este turno.')).toBeInTheDocument());
  fireEvent.click(screen.getByRole('tab', { name: 'Cambios' }));
  expect(screen.getByText('Sin cambios de archivos en este turno.')).toBeVisible();
});
