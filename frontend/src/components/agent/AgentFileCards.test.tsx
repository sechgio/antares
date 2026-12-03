import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import AgentFileCards, { _resetFileInfoCache, fileReferences, formatFileSize } from './AgentFileCards';
import { ToastProvider, useToast } from '../../hooks/useToast';
import { FileForwardContext, FilePreviewContext } from './filePreviewContext';

beforeEach(() => {
  vi.restoreAllMocks();
  _resetFileInfoCache();
});

it('detecta entregables citados en enlaces y código, sin imágenes ni scripts', () => {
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
