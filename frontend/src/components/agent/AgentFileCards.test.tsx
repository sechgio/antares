import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import AgentFileCards, { _resetFileInfoCache, fileReferences, formatFileSize } from './AgentFileCards';
import { ToastProvider, useToast } from '../../hooks/useToast';
import { FileForwardContext, FilePreviewContext } from './filePreviewContext';

beforeEach(() => {
  vi.restoreAllMocks();
  _resetFileInfoCache();
});

afterEach(() => { vi.unstubAllGlobals(); });

it('detecta entregables citados en enlaces y código, sin imágenes ni scripts', () => {
  expect(fileReferences('[Excel](attachment:Con espacios.xlsx) y [Excel](sandbox:/mnt/data/Con%20espacios.xlsx)'))
    .toEqual(['Con espacios.xlsx']);
  expect(
    fileReferences(
      'Listo: **`valorizacion.pdf`**, [Excel](<C:/x/VALORIZACION 1.xlsx>), `build.py`, `foto.png` y otra vez `valorizacion.pdf`',
    ),
  ).toEqual(['valorizacion.pdf', 'C:/x/VALORIZACION 1.xlsx']);
});

it('formatea tamaños como la referencia', () => {
  expect(formatFileSize(191_000)).toBe('191 kB');
  expect(formatFileSize(1_234_567)).toBe('1,2 MB');
  expect(formatFileSize(512)).toBe('512 B');
});

it('presenta la versión actual una vez por archivo y omite el artefacto que ya tiene tarjeta', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  const file = { resource: 'datos.csv', exists: true as const, file_id: 'f', name: 'datos.csv', size: 80,
    mtime_ms: 2000, history_id: 'draft-1', sha256: 'hash2', revision: 2 };
  vi.spyOn(agentApi, 'agentFileInfo').mockResolvedValue({ files: [file, { ...file, resource: 'C:/tmp/datos.csv' },
    { ...file, resource: 'otra/datos.csv', file_id: 'f2', artifact_id: 'a1' }] });
  vi.spyOn(agentApi, 'agentFilePreview').mockResolvedValue({ name: 'datos.csv', size: 80, kind: 'spreadsheet', sheets: ['Data'],
    rows: [['Distrito', 'Metros'], ['Lima', '12']], sheet: 0, pages: 1, page: 0, row_start: 1, total_rows: 2, total_columns: 2, truncated: false });
  render(<ToastProvider><AgentFileCards sessionId="s1" since={0} artifactIds={['a1']}
    text="Revisé datos.csv y [su alias](C:/tmp/datos.csv), [otra](otra/datos.csv)" /></ToastProvider>);
  expect(await screen.findAllByRole('button', { name: 'Previsualizar datos.csv' })).toHaveLength(1);
  expect(screen.getByText(/v2/)).toBeInTheDocument();
  expect(await screen.findByText(/Distrito · Metros/)).toBeInTheDocument();
  expect(screen.getByText('Versiones y edición')).toBeInTheDocument();
});

it('compara dos versiones y refresca la tarjeta tras restaurar', async () => {
  const current = { resource: 'datos.csv', exists: true as const, name: 'datos.csv', size: 9, mtime_ms: 10,
    history_id: 'draft-1', sha256: 'hash2', revision: 2 };
  vi.spyOn(agentApi, 'agentFileInfo').mockResolvedValueOnce({ files: [current] })
    .mockResolvedValue({ files: [{ ...current, sha256: 'hash1', revision: 3 }] });
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async params => {
    if (params.action === 'versions') return { revisions: [{ revision: 1, parent_revision: null }, { revision: 2, parent_revision: 1 }] };
    if (params.action === 'restore') return { restored: 1, sha256: 'hash1' };
    return { detail: params.revision === 1 ? 'Antes' : 'Después' };
  });
  render(<ToastProvider><AgentFileCards sessionId="s1" since={0} text="Listo datos.csv" /></ToastProvider>);
  fireEvent.click(await screen.findByText('Versiones y edición'));
  fireEvent.click(await screen.findByText('Comparar v1'));
  expect(await screen.findByText('Antes')).toBeInTheDocument();
  expect(screen.getByText('Después')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Restaurar v1'));
  expect(await screen.findByText(/v3/)).toBeInTheDocument();
  expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'restore', revision: 1, sha256: 'hash2' }));
});

it('muestra solo los archivos creados o modificados en el turno y abre la vista previa', async () => {
  const info = vi.spyOn(agentApi, 'agentFileInfo').mockResolvedValue({
    files: [
      { resource: 'nuevo.xlsx', exists: true, name: 'VALORIZACION_26302141.xlsx', size: 1_200_000, mtime_ms: 5_000 },
      { resource: 'origen.xlsx', exists: true, name: 'origen.xlsx', size: 10, mtime_ms: 1_000 },
      { resource: 'falta.pdf', exists: false },
    ],
  });
  const preview = vi.fn();
  render(
    <ToastProvider>
      <FilePreviewContext.Provider value={preview}>
        <AgentFileCards sessionId="s1" since={4_000} text="Hecho: `nuevo.xlsx`, a partir de `origen.xlsx`; `falta.pdf`" />
      </FilePreviewContext.Provider>
    </ToastProvider>,
  );
  const card = await screen.findByRole('button', { name: 'Previsualizar VALORIZACION_26302141.xlsx' });
  expect(info).toHaveBeenCalledWith('s1', ['nuevo.xlsx', 'origen.xlsx', 'falta.pdf']);
  expect(card).toHaveTextContent('1,2 MB');
  expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
    'Previsualizar VALORIZACION_26302141.xlsx',
    'Descargar VALORIZACION_26302141.xlsx',
  ]);
  fireEvent.click(card);
  expect(preview).toHaveBeenCalledWith('nuevo.xlsx');
});

it('no consulta nada si la respuesta no cita archivos', () => {
  const info = vi.spyOn(agentApi, 'agentFileInfo');
  const { container } = render(
    <ToastProvider>
      <AgentFileCards sessionId="s1" since={0} text="Sin archivos." />
    </ToastProvider>,
  );
  expect(info).not.toHaveBeenCalled();
  expect(container).toBeEmptyDOMElement();
});

function ToastMessages() {
  return <>{useToast().toasts.map((toast) => <p key={toast.id}>{toast.message}</p>)}</>;
}

it('descarga el archivo y lo reenvía al mensaje', async () => {
  vi.spyOn(agentApi, 'agentFileInfo').mockResolvedValue({
    files: [{ resource: 'valo.xlsx', exists: true, name: 'valo.xlsx', size: 140_000, mtime_ms: 5_000 }],
  });
  const save = vi.spyOn(agentApi, 'agentFileSave').mockResolvedValue({ saved: true, name: 'valo.xlsx' });
  const forward = vi.fn();
  render(
    <ToastProvider>
      <FileForwardContext.Provider value={forward}>
        <AgentFileCards sessionId="s1" since={0} text="Listo: `valo.xlsx`" />
      </FileForwardContext.Provider>
      <ToastMessages />
    </ToastProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Descargar valo.xlsx' }));
  expect(save).toHaveBeenCalledWith('s1', 'valo.xlsx');
  expect(await screen.findByText('Guardado como valo.xlsx')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reenviar valo.xlsx al mensaje' }));
  expect(forward).toHaveBeenCalledWith('valo.xlsx');
});
