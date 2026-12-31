import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { useKeyboardShortcut } from '@/hooks/useKeyboardShortcut';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignCanvas } from '@/api/designApi';
import DesignApp from './DesignApp';
import CommentPopover from './studio/CommentPopover';
import { DESIGN_PROJECT_TOOLS } from './studio/designProject';

const designApi = {
  designCanvasList: vi.fn(),
  designCanvasGet: vi.fn(),
  designCanvasCreateEmpty: vi.fn(),
  designCanvasSave: vi.fn(),
  designCanvasBind: vi.fn(),
  designCanvasView: vi.fn(async () => ({ ok: true })),
  designCanvasDelete: vi.fn(),
  designCanvasTrash: vi.fn(),
  designCanvasTrashRestore: vi.fn(),
  designCanvasTrashPurge: vi.fn(),
  designCanvasHistory: vi.fn(),
  designCanvasRestore: vi.fn(),
  designCanvasExportPdf: vi.fn(),
  designCanvasExportPng: vi.fn(),
};
const agent = {
  agentSessionsList: vi.fn(),
  agentSessionCreate: vi.fn(),
  agentToolsList: vi.fn(),
  agentToolsSet: vi.fn(),
  agentMessageSend: vi.fn(),
  agentMessagesList: vi.fn(),
  agentSessionDelete: vi.fn(),
};
const confirm = vi.fn();
let notify: ((method: string, params: unknown) => void) | null = null;

vi.mock('@/api', () => ({ api: new Proxy({}, { get: (_t, key: string) => designApi[key as keyof typeof designApi] }) }));
vi.mock('@/api/agentApi', () => ({ agentApi: new Proxy({}, { get: (_t, key: string) => agent[key as keyof typeof agent] }) }));
vi.mock('@/api/aiProvidersApi', () => ({
  aiProvidersApi: {
    aiProvidersList: async () => ({
      providers: [{ id: 'openai', provider: 'openai', label: 'OpenAI', configured: true, needs_key: true, has_key: true, default_model: 'gpt-5' }],
    }),
  },
}));
vi.mock('@/api/core', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  onNotify: (cb: (method: string, params: unknown) => void) => {
    notify = cb;
    return () => { notify = null; };
  },
}));
vi.mock('@/hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));
vi.mock('@/components/agent/AgentView', () => ({
  default: ({ pinnedSessionId }: { pinnedSessionId?: string }) => <div data-testid="agent-chat" data-session={pinnedSessionId} />,
}));

const project = (over: Partial<DesignCanvas> = {}): DesignCanvas => ({
  version: 1,
  kind: 'canvas',
  id: 'c1',
  title: 'App de recetas',
  prompt: '',
  updatedAt: '2026-12-01T10:00:00Z',
  boards: {
    'Home.html': { x: 0, y: 0, w: 390, h: 844, title: 'Inicio', html: '<a href="Detail.html">Ver receta</a>' },
    'Detail.html': { x: 470, y: 0, w: 390, h: 844, title: 'Detalle', html: '<p>Receta</p>' },
  },
  order: ['Home.html', 'Detail.html'],
  notes: {},
  revision: 3,
  ...over,
});

describe('DesignApp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    notify = null;
    designApi.designCanvasList.mockResolvedValue({ canvases: [] });
    designApi.designCanvasTrash.mockResolvedValue({ canvases: [] });
    designApi.designCanvasSave.mockImplementation(async (canvas: DesignCanvas) => ({ canvas: { ...canvas, revision: (canvas.revision ?? 0) + 1 } }));
    designApi.designCanvasBind.mockImplementation(async (id: string, session: string) => ({ canvas: project({ id, agentSessionId: session, revision: 9 }) }));
    agent.agentSessionsList.mockResolvedValue({ sessions: [] });
    agent.agentSessionCreate.mockResolvedValue({ session: { id: 's1' } });
    agent.agentToolsList.mockResolvedValue({
      tools: [
        { name: 'fs_read', enabled: true },
        { name: 'design_canvas_write', enabled: true },
        { name: 'web_open', enabled: false },
      ],
    });
    agent.agentToolsSet.mockResolvedValue({ tools: [] });
    agent.agentMessageSend.mockResolvedValue({});
  });

  it('empieza un proyecto desde el compositor con una conversación del agente', async () => {
    designApi.designCanvasCreateEmpty.mockResolvedValue({ canvas: project({ boards: {}, order: [], title: 'Lienzo sin título', revision: 1 }) });
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's1', boards: {}, order: [] }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's1' }] });
    render(<DesignApp />);
    const box = screen.getByLabelText('Describe lo que quieres generar');
    fireEvent.change(box, { target: { value: 'app de recetas con cuatro pantallas' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar' })).toBeEnabled());
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    const send = screen.getByRole('button', { name: 'Enviar' });
    expect(send).toHaveAttribute('aria-busy', 'true');
    expect(send).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(send);
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(agent.agentMessageSend).toHaveBeenCalledWith('s1', 'app de recetas con cuatro pantallas', expect.any(String)));
    expect(designApi.designCanvasCreateEmpty).toHaveBeenCalledTimes(1);
    expect(agent.agentSessionCreate).toHaveBeenCalledWith(expect.objectContaining({ provider: 'openai', title: 'Design · app de recetas con cuatro pantallas' }));
    const tools = agent.agentToolsSet.mock.calls[0][1] as string[];
    expect(tools).toContain('fs_read');
    expect(tools).toContain('design_board_write');
    expect(tools).not.toContain('design_canvas_write');
    expect(tools).not.toContain('web_open');
    expect(designApi.designCanvasBind).toHaveBeenCalledWith('c1', 's1');
    expect(await screen.findByTestId('agent-chat')).toHaveAttribute('data-session', 's1');
    expect(screen.getByRole('tab', { name: /Archivos de diseño/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('alterna el chat y el espacio compacto sin remontar la conversación', async () => {
    localStorage.setItem('design.route', JSON.stringify({ view: 'project', id: 'c1' }));
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    agent.agentToolsList.mockResolvedValue({ tools: DESIGN_PROJECT_TOOLS.map((name) => ({ name, enabled: true })) });
    render(<DesignApp />);
    const chat = await screen.findByTestId('agent-chat');
    const split = chat.closest('[data-compact-pane]');
    expect(split).toHaveAttribute('data-compact-pane', 'workspace');
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar chat del proyecto' }));
    expect(split).toHaveAttribute('data-compact-pane', 'chat');
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar espacio de trabajo' }));
    expect(split).toHaveAttribute('data-compact-pane', 'workspace');
    expect(screen.getByTestId('agent-chat')).toBe(chat);
  });

  it('no reescribe las herramientas de un proyecto que ya las tiene', async () => {
    designApi.designCanvasList.mockResolvedValue({ canvases: [{ id: 'c1', name: 'App de recetas', updatedAt: '', boardCount: 2, cover: { html: '<p>x</p>', w: 390, h: 844 } }] });
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    agent.agentToolsList.mockResolvedValue({ tools: DESIGN_PROJECT_TOOLS.map((name) => ({ name, enabled: true })) });
    render(<DesignApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir App de recetas' }));
    expect(await screen.findByTestId('agent-chat')).toHaveAttribute('data-session', 's9');
    await waitFor(() => expect(agent.agentToolsList).toHaveBeenCalledWith('s9'));
    expect(agent.agentToolsSet).not.toHaveBeenCalled();
  });

  it('reserva Ctrl+0 para el zoom solo en la pestaña Lienzo', async () => {
    designApi.designCanvasList.mockResolvedValue({ canvases: [{ id: 'c1', name: 'Recetas', boardCount: 1 }] });
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    const openReports = vi.fn();
    renderHook(() => useKeyboardShortcut('0', openReports, { ctrl: true }));
    render(<DesignApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir Recetas' }));
    const files = await screen.findByRole('tab', { name: /Archivos de diseño/ });
    fireEvent.keyDown(document.body, { key: '0', ctrlKey: true });
    expect(openReports).not.toHaveBeenCalled();
    fireEvent.click(files);
    fireEvent.keyDown(document.body, { key: '0', ctrlKey: true });
    expect(openReports).toHaveBeenCalledOnce();
  });

  it('abre un proyecto reciente, enseña sus archivos y se actualiza cuando el agente lo cambia', async () => {
    designApi.designCanvasList.mockResolvedValue({ canvases: [{ id: 'c1', name: 'App de recetas', updatedAt: '', boardCount: 2, cover: { html: '<p>x</p>', w: 390, h: 844 } }] });
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    render(<DesignApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir App de recetas' }));
    expect(await screen.findByTestId('agent-chat')).toHaveAttribute('data-session', 's9');
    expect(agent.agentSessionCreate).not.toHaveBeenCalled();
    await waitFor(() => expect(agent.agentToolsSet).toHaveBeenCalledWith('s9', expect.arrayContaining(['fs_read', 'design_layers_edit', 'design_board_screenshot'])));

    fireEvent.click(screen.getByRole('tab', { name: /Archivos de diseño/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Home.html' }));
    expect(screen.getByTitle('Vista previa de Home.html').getAttribute('sandbox')).toBe('allow-same-origin');
    fireEvent.click(screen.getByRole('tab', { name: 'Código fuente' }));
    expect(screen.getByLabelText('Código fuente de Home.html')).toHaveTextContent('Ver receta');

    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9', revision: 4, boards: { ...project().boards, 'Home.html': { x: 0, y: 0, w: 390, h: 844, html: '<p>Nueva portada</p>' } } }) });
    act(() => notify?.('design.canvas_changed', { id: 'c1', revision: 4 }));
    await waitFor(() => expect(screen.getByLabelText('Código fuente de Home.html')).toHaveTextContent('Nueva portada'));

    fireEvent.click(screen.getByRole('button', { name: 'Volver a proyectos' }));
    expect(await screen.findByText('¿Qué diseñamos hoy?')).toBeInTheDocument();
  });

  it('crea una conversación nueva si la del proyecto ya no existe', async () => {
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 'borrada' }) });
    localStorage.setItem('design.route', JSON.stringify({ view: 'project', id: 'c1' }));
    render(<DesignApp />);
    expect(await screen.findByTestId('agent-chat')).toHaveAttribute('data-session', 's1');
    expect(designApi.designCanvasBind).toHaveBeenCalledWith('c1', 's1');
  });

  it('restaura una versión anterior del lienzo', async () => {
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    designApi.designCanvasHistory.mockResolvedValue({ versions: [{ versionId: '000000000000001-000002', updatedAt: '2026-12-01T10:00:00Z', revision: 2, boardCount: 1, reason: 'Agente: artboard Home.html' }] });
    designApi.designCanvasRestore.mockResolvedValue({ canvas: project({ agentSessionId: 's9', revision: 5 }) });
    localStorage.setItem('design.route', JSON.stringify({ view: 'project', id: 'c1' }));
    render(<DesignApp />);
    fireEvent.click(await screen.findByRole('button', { name: /Versiones/ }));
    const menu = await screen.findByRole('menu', { name: 'Versiones' });
    fireEvent.click(await within(menu).findByRole('menuitem', { name: /Antes de: Agente: artboard Home.html/ }));
    await waitFor(() => expect(designApi.designCanvasRestore).toHaveBeenCalledWith('c1', '000000000000001-000002'));
  });

  it('mantiene el foco y permite reintentar un comentario si falla el envío', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('Sin conexión')).mockResolvedValueOnce(undefined);
    render(<CommentPopover label="Título" x={0} y={0} onCancel={vi.fn()} onSend={send} />);
    const input = screen.getByLabelText('Comentario');
    fireEvent.change(input, { target: { value: 'Más grande' } });
    const button = screen.getByRole('button', { name: 'Enviar al chat' });
    button.focus();
    fireEvent.click(button);
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(button);
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión');
    expect(button).toHaveAttribute('aria-busy', 'false');
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('envía al chat un comentario sobre un elemento del artboard', async () => {
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    localStorage.setItem('design.route', JSON.stringify({ view: 'project', id: 'c1' }));
    render(<DesignApp />);
    expect(await screen.findByTestId('agent-chat')).toHaveAttribute('data-session', 's9');
    fireEvent.click(screen.getByRole('tab', { name: /Archivos de diseño/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Detail.html' }));
    const frame = screen.getByTitle('Vista previa de Detail.html') as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<main><h1>Receta</h1></main>';
    fireEvent.load(frame);
    fireEvent.click(screen.getByRole('button', { name: 'Comentar' }));
    fireEvent.click(doc.querySelector('h1')!);
    const popover = await screen.findByRole('dialog', { name: 'Comentario para el agente' });
    fireEvent.change(within(popover).getByLabelText('Comentario'), { target: { value: 'Más grande' } });
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const send = within(popover).getByRole('button', { name: /Enviar al chat/ });
    fireEvent.click(send);
    await within(popover).findByText(/Envío cancelado/);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('Más grande') }));
    expect(agent.agentMessageSend).not.toHaveBeenCalled();
    expect(within(popover).getByLabelText('Comentario')).toHaveValue('Más grande');
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(agent.agentMessageSend).toHaveBeenCalledWith('s9', expect.stringContaining('Más grande'), expect.any(String)));
    expect(agent.agentMessageSend).toHaveBeenCalledTimes(1);
    const message = agent.agentMessageSend.mock.calls[0][1] as string;
    expect(message).toContain('Detail.html');
    expect(message).toContain('`main > h1`');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Comentario para el agente' })).not.toBeInTheDocument());
  });

  it('añade el tipo de proyecto y la fidelidad al primer mensaje', async () => {
    designApi.designCanvasCreateEmpty.mockResolvedValue({ canvas: project({ boards: {}, order: [], revision: 1 }) });
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's1', boards: {}, order: [] }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's1' }] });
    render(<DesignApp />);
    fireEvent.click(screen.getByRole('radio', { name: 'App móvil' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Boceto' }));
    const box = screen.getByLabelText('Describe lo que quieres generar');
    fireEvent.change(box, { target: { value: 'app de recetas' } });
    expect(screen.getByText(/Fidelidad: boceto/)).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar' })).toBeEnabled());
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(agent.agentMessageSend).toHaveBeenCalled());
    const message = agent.agentMessageSend.mock.calls[0][1] as string;
    expect(message.startsWith('app de recetas\n\nFormato: app móvil, un artboard de 390 × 844')).toBe(true);
    expect(message).toContain('Fidelidad: boceto');
    expect(designApi.designCanvasSave).toHaveBeenCalledWith(expect.objectContaining({ title: 'app de recetas', prompt: 'app de recetas' }));
    expect(localStorage.getItem('design.projectKind')).toBe('movil');
  });

  it('edita el texto del artboard en la vista previa y lo guarda en el lienzo', async () => {
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    localStorage.setItem('design.route', JSON.stringify({ view: 'project', id: 'c1' }));
    render(<DesignApp />);
    expect(await screen.findByTestId('agent-chat')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Archivos de diseño/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Detail.html' }));
    const frame = screen.getByTitle('Vista previa de Detail.html') as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<p>Receta</p>';
    fireEvent.load(frame);
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    expect(screen.getByRole('button', { name: 'Editar' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/Pulsa un texto para reescribirlo/)).toBeInTheDocument();
    const paragraph = doc.querySelector('p')!;
    fireEvent.click(paragraph);
    expect(paragraph).toHaveAttribute('contenteditable', 'true');
    paragraph.textContent = 'Receta de lentejas';
    paragraph.dispatchEvent(new FocusEvent('blur'));
    await waitFor(() => expect(designApi.designCanvasSave).toHaveBeenCalled());
    const saved = designApi.designCanvasSave.mock.calls.at(-1)?.[0] as DesignCanvas;
    expect(saved.boards['Detail.html'].html).toBe('<p>Receta de lentejas</p>');
    expect(saved.boards['Home.html'].html).toContain('Ver receta');
  });

  it('pide variantes al agente y duplica artboards desde los archivos', async () => {
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    localStorage.setItem('design.route', JSON.stringify({ view: 'project', id: 'c1' }));
    render(<DesignApp />);
    expect(await screen.findByTestId('agent-chat')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Archivos de diseño/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Duplicar Home.html' }));
    await waitFor(() => expect(designApi.designCanvasSave).toHaveBeenCalled());
    const saved = designApi.designCanvasSave.mock.calls.at(-1)?.[0] as DesignCanvas;
    expect(saved.order).toEqual(['Home.html', 'Home-copia.html', 'Detail.html']);
    expect(saved.boards['Home-copia.html']).toMatchObject({ title: 'Inicio (copia)', w: 390, h: 844, html: saved.boards['Home.html'].html });

    fireEvent.click(await screen.findByRole('button', { name: 'Abrir Detail.html' }));
    confirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: /Variantes/ }));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('Crea 3 variantes del artboard Detail.html') }));
    await waitFor(() => expect(agent.agentMessageSend).toHaveBeenCalledWith('s9', expect.stringContaining('Crea 3 variantes del artboard Detail.html'), expect.any(String)));
  });

  it('exporta el lienzo como PDF', async () => {
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    designApi.designCanvasExportPdf.mockResolvedValue({ pdf_base64: 'QUJD', filename: 'App de recetas.pdf' });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    const createUrl = vi.fn(() => 'blob:pdf');
    Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    localStorage.setItem('design.route', JSON.stringify({ view: 'project', id: 'c1' }));
    render(<DesignApp />);
    fireEvent.click(await screen.findByRole('button', { name: /Compartir/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Exportar como PDF' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(designApi.designCanvasExportPdf).toHaveBeenCalledWith('c1');
    click.mockRestore();
  });

  it('exporta un artboard como PNG', async () => {
    designApi.designCanvasGet.mockResolvedValue({ canvas: project({ agentSessionId: 's9' }) });
    designApi.designCanvasExportPng.mockResolvedValue({ png_base64: 'QUJD', filename: 'Inicio.png' });
    agent.agentSessionsList.mockResolvedValue({ sessions: [{ id: 's9' }] });
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:png'), revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    localStorage.setItem('design.route', JSON.stringify({ view: 'project', id: 'c1' }));
    render(<DesignApp />);
    expect(await screen.findByTestId('agent-chat')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Archivos de diseño/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Home.html' }));
    const share = await screen.findAllByRole('button', { name: /Compartir/ });
    fireEvent.click(share[share.length - 1]);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Exportar como PNG' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(designApi.designCanvasExportPng).toHaveBeenCalledWith('c1', 'Home.html');
    click.mockRestore();
  });

  it('elimina un proyecto tras confirmarlo', async () => {
    designApi.designCanvasList.mockResolvedValue({ canvases: [{ id: 'c1', name: 'App de recetas', updatedAt: '', boardCount: 2 }] });
    designApi.designCanvasDelete.mockResolvedValue({ deleted: true, id: 'c1' });
    confirm.mockResolvedValue(true);
    render(<DesignApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar App de recetas' }));
    await waitFor(() => expect(designApi.designCanvasDelete).toHaveBeenCalledWith('c1'));
    expect(screen.queryByRole('button', { name: /Nueva presentación/ })).not.toBeInTheDocument();
  });

  it('al eliminar un proyecto borra su conversación solo si nunca se usó', async () => {
    designApi.designCanvasList.mockResolvedValue({ canvases: [
      { id: 'c1', name: 'Vacío', updatedAt: '', boardCount: 0, agentSessionId: 's-c1' },
      { id: 'c2', name: 'Usado', updatedAt: '', boardCount: 1, agentSessionId: 's-c2' },
    ] });
    designApi.designCanvasDelete.mockResolvedValue({ deleted: true });
    agent.agentMessagesList.mockImplementation(async (id: string) => ({ messages: id === 's-c2' ? [{ role: 'user' }] : [] }));
    agent.agentSessionDelete.mockResolvedValue({ deleted: true });
    confirm.mockResolvedValue(true);
    render(<DesignApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar Vacío' }));
    await waitFor(() => expect(agent.agentSessionDelete).toHaveBeenCalledWith('s-c1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar Usado' }));
    await waitFor(() => expect(designApi.designCanvasDelete).toHaveBeenCalledWith('c2'));
    await waitFor(() => expect(agent.agentMessagesList).toHaveBeenCalledWith('s-c2'));
    expect(agent.agentSessionDelete).toHaveBeenCalledTimes(1);
  });

  it('recupera un proyecto de la papelera o lo elimina definitivamente', async () => {
    const deletedAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
    designApi.designCanvasTrash.mockResolvedValue({ canvases: [{ id: 'c1', name: 'App de recetas', deletedAt, boardCount: 2 }] });
    designApi.designCanvasTrashRestore.mockResolvedValue({ canvas: project() });
    designApi.designCanvasTrashPurge.mockResolvedValue({ deleted: true, id: 'c1' });
    render(<DesignApp />);
    const trash = await screen.findByRole('region', { name: 'Papelera' });
    expect(trash).toHaveTextContent('se borra en 28 días');
    fireEvent.click(within(trash).getByRole('button', { name: 'Restaurar App de recetas' }));
    await waitFor(() => expect(designApi.designCanvasTrashRestore).toHaveBeenCalledWith('c1'));

    confirm.mockResolvedValue(false);
    fireEvent.click(within(trash).getByRole('button', { name: 'Eliminar definitivamente App de recetas' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(designApi.designCanvasTrashPurge).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    fireEvent.click(within(trash).getByRole('button', { name: 'Eliminar definitivamente App de recetas' }));
    await waitFor(() => expect(designApi.designCanvasTrashPurge).toHaveBeenCalledWith('c1'));
  });
});
