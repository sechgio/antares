import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentFilePreview as FilePreviewData } from '../../api/agentApi';
import AgentFilePreview from './AgentFilePreview';

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));

afterEach(() => vi.restoreAllMocks());
const target = { kind: 'resource', resource: 'informe.pdf' } as const;

it('carga páginas PDF, ajusta el zoom y cierra con Escape', async () => {
  const preview = vi.spyOn(agentApi, 'agentFilePreview').mockImplementation(async (_session, _target, page = 0) => ({
    kind: 'pdf', name: 'informe.pdf', size: 1024, page, pages: 2, png_base64: 'cG5n',
  }));
  const close = vi.fn();
  render(<AgentFilePreview sessionId="s1" target={target} onClose={close} />);
  expect(await screen.findByAltText('Página 1 de informe.pdf')).toBeInTheDocument();
  expect(screen.getByLabelText('Página anterior')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Acercar'));
  expect(screen.getByAltText('Página 1 de informe.pdf')).toHaveStyle({ width: '125%' });
  fireEvent.click(screen.getByLabelText('Página siguiente'));
  expect(await screen.findByAltText('Página 2 de informe.pdf')).toBeInTheDocument();
  expect(preview).toHaveBeenLastCalledWith('s1', target, 1, 0);
  expect(screen.getByLabelText('Página siguiente')).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText('Cerrar vista previa'), { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});

it('carga más filas de Excel sin paginador y cambia de hoja con las pestañas', async () => {
  const preview = vi.spyOn(agentApi, 'agentFilePreview').mockImplementation(async (_session, _target, page = 0, sheet = 0) => ({
    kind: 'spreadsheet', name: 'datos.xlsx', size: 500, sheets: ['Resumen', 'Detalle'], sheet, page,
    pages: 2, total_rows: 51, total_columns: 2, rows: [[`${sheet ? 'Detalle' : 'Resumen'} ${page}`, '42']], row_start: page * 50 + 1, truncated: false,
  }));
  render(<AgentFilePreview sessionId="s1" target={target} onClose={vi.fn()} />);
  expect(await screen.findByText('Resumen 0')).toBeInTheDocument();
  expect(await screen.findByText('Resumen 1')).toBeInTheDocument();
  expect(preview).toHaveBeenLastCalledWith('s1', target, 1, 0);
  expect(screen.queryByLabelText('Página siguiente')).toBeNull();
  expect(screen.queryByText(/filas ·/)).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Detalle' }));
  expect(await screen.findByText('Detalle 0')).toBeInTheDocument();
  expect(preview).toHaveBeenCalledWith('s1', target, 0, 1);
  expect(screen.getByRole('tab', { name: 'Detalle' })).toHaveAttribute('aria-selected', 'true');
});

it('dibuja la hoja con el formato de Excel: anchos, combinadas, estilos y desborde', async () => {
  vi.spyOn(agentApi, 'agentFilePreview').mockResolvedValue({
    kind: 'spreadsheet', name: 'reporte.xlsx', size: 500, sheets: ['Hoja1'], sheet: 0, page: 0, pages: 1,
    total_rows: 3, total_columns: 3, row_start: 1, truncated: false,
    rows: [['Reporte mensual', '', ''], ['Título algo más largo', '', ''], ['Total', 'S/ 1,987.70', '']],
    columns: [100, 80, 0], heights: [30, null, null], merges: [[1, 0, 1, 1]],
    palette: [{}, { b: 1, align: 'center', size: 24 }, { num: 1, bg: '#4472C4', color: '#FFFFFF', bb: '2px solid #000000' }],
    styles: [[1, 0, 0], [0, 0, 0], [0, 2, 0]],
  });
  render(<AgentFilePreview sessionId="s1" target={target} onClose={vi.fn()} />);
  const title = await screen.findByRole('cell', { name: 'Reporte mensual' });
  expect(title).toHaveAttribute('colspan', '2');
  expect(title).toHaveStyle({ fontWeight: '700', textAlign: 'center', height: '30px' });
  expect(screen.getByRole('cell', { name: 'Título algo más largo' })).toHaveAttribute('colspan', '2');
  expect(screen.getByRole('cell', { name: 'S/ 1,987.70' })).toHaveStyle({ textAlign: 'right', color: '#FFFFFF' });
  expect(screen.queryByRole('tablist')).toBeNull();
});

it('muestra Word estructurado y no interpreta contenido como HTML', async () => {
  vi.spyOn(agentApi, 'agentFilePreview').mockResolvedValue({ kind: 'document', name: 'acta.docx', size: 500, truncated: true,
    blocks: [{ kind: 'paragraph', text: 'Acta', style: 'h1' }, { kind: 'table', rows: [['<script>mal()</script>', 'Listo']] }] });
  const { container } = render(<AgentFilePreview sessionId="s1" target={target} onClose={vi.fn()} />);
  expect(await screen.findByRole('heading', { name: 'Acta' })).toBeInTheDocument();
  expect(screen.getByRole('cell', { name: '<script>mal()</script>' })).toBeInTheDocument();
  expect(container.querySelector('script')).toBeNull();
  expect(screen.getByText('Se muestra una parte del contenido por su tamaño.')).toBeInTheDocument();
});

it('permite reintentar y descarta respuestas después de desmontar', async () => {
  let finish: (data: FilePreviewData) => void = () => {};
  const preview = vi.spyOn(agentApi, 'agentFilePreview').mockRejectedValueOnce(new Error('No autorizado'))
    .mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const { unmount } = render(<AgentFilePreview sessionId="s1" target={target} onClose={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('No autorizado');
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(preview).toHaveBeenCalledTimes(2);
  unmount();
  await act(async () => { finish({ kind: 'text', name: 't.txt', size: 1, text: 'Respuesta tardía', truncated: false }); });
  expect(screen.queryByText('Respuesta tardía')).toBeNull();
});

it('reabre el PDF elegido desde el mismo enlace mientras la selección siga vigente', async () => {
  const link = { kind: 'resource', resource: 'consolidado.pdf' } as const;
  const attach = vi.spyOn(agentApi, 'agentAttach').mockResolvedValueOnce({ attachments: [] })
    .mockResolvedValueOnce({ attachments: [{ id: 'elegido', name: link.resource, kind: 'files' }] });
  const preview = vi.spyOn(agentApi, 'agentFilePreview').mockImplementation(async (_session, requested, page = 0) => {
    if (requested.kind === 'resource') throw new Error('El archivo ya no está disponible');
    return { kind: 'pdf', name: requested.name, size: 1024, page, pages: 2, png_base64: 'cG5n' };
  });
  const original = render(<AgentFilePreview sessionId="s1" target={link} initialPage={1} onClose={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('El archivo ya no está disponible');
  const pick = screen.getByRole('button', { name: 'Seleccionar archivo…' });
  await act(async () => { fireEvent.click(pick); });
  expect(attach).toHaveBeenCalledWith('files');
  expect(preview).toHaveBeenCalledExactlyOnceWith('s1', link, 1, 0);
  await act(async () => { fireEvent.click(pick); });
  expect(await screen.findByAltText('Página 1 de consolidado.pdf')).toBeVisible();
  const selected = { kind: 'attachment', id: 'elegido', name: link.resource };
  expect(preview).toHaveBeenLastCalledWith('s1', selected, 0, 0);
  fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
  expect(await screen.findByAltText('Página 2 de consolidado.pdf')).toBeVisible();
  expect(preview).toHaveBeenLastCalledWith('s1', selected, 1, 0);
  original.unmount();

  const other = render(<AgentFilePreview sessionId="s2" target={link} onClose={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('El archivo ya no está disponible');
  expect(preview).toHaveBeenLastCalledWith('s2', link, 0, 0);
  other.unmount();

  const reopened = render(<AgentFilePreview sessionId="s1" target={link} onClose={vi.fn()} />);
  expect(await screen.findByAltText('Página 1 de consolidado.pdf')).toBeVisible();
  expect(preview).toHaveBeenLastCalledWith('s1', selected, 0, 0);
  expect(attach).toHaveBeenCalledTimes(2);
  reopened.unmount();

  preview.mockRejectedValueOnce(new Error('Un adjunto ya no está disponible; vuelve a adjuntarlo'));
  render(<AgentFilePreview sessionId="s1" target={link} onClose={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('El archivo ya no está disponible');
  expect(preview).toHaveBeenLastCalledWith('s1', link, 0, 0);
});

it('previsualiza un PDF del agente por su hash y registra la revisión desde el panel', async () => {
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async (params) =>
    params.action === 'review' ? { reviewed: true, sha256: 'hash' } : { png_base64: 'cG5n', pages: 2, sha256: 'hash' });
  const onReviewed = vi.fn();
  render(<AgentFilePreview sessionId="s1" onClose={vi.fn()} target={{ kind: 'artifact', artifactId: 'a1', fileIndex: 0,
    sha256: 'hash', name: 'Informe.pdf', size: 2048, reviewed: false, onReviewed }} />);
  expect(await screen.findByAltText('Página 1 de Informe.pdf')).toBeInTheDocument();
  expect(action).toHaveBeenCalledWith(expect.objectContaining({ session_id: 's1', artifact_id: 'a1', file_index: 0, action: 'preview', sha256: 'hash', page: 0 }));
  fireEvent.click(screen.getByRole('button', { name: 'He revisado este PDF' }));
  await waitFor(() => expect(onReviewed).toHaveBeenCalledOnce());
  expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'review', sha256: 'hash', file_index: 0 }));
  expect(screen.getByRole('button', { name: 'PDF revisado' })).toBeDisabled();
});
