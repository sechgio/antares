import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentBrowserState } from '../../api/agentApi';
import AgentBrowserPanel from './AgentBrowserPanel';

const { addToast, confirm } = vi.hoisted(() => ({ addToast: vi.fn(), confirm: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));

const base: AgentBrowserState = {
  open: false, url: '', title: '', loading: false, can_go_back: false, can_go_forward: false, docked: true, user_control: false,
};

beforeEach(() => {
  vi.restoreAllMocks();
  globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
  vi.spyOn(agentApi, 'agentBrowserCapture').mockResolvedValue({ png_base64: 'iVBOR', width: 800, height: 600, url: '', title: '' });
});

it('evita la pestaña vacía mientras recibe el HTML y descarta una consulta inicial atrasada', async () => {
  const initial = Promise.withResolvers<AgentBrowserState>();
  let notify: ((method: string, params: unknown) => void) | undefined;
  vi.spyOn(window.electronAPI, 'onNotify').mockImplementation(cb => { notify = cb; return () => { notify = undefined; }; });
  vi.spyOn(agentApi, 'agentBrowser').mockImplementation(async action => action === 'state' ? initial.promise : base);
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  expect(screen.queryByText('Pestaña del agente')).toBeNull();
  const url = 'antares-page://frame/abc/index.html';
  await act(async () => { notify?.('agent.browser', { ...base, open: true, url }); });
  await act(async () => { initial.resolve(base); });
  expect(screen.getByLabelText('Dirección del navegador del agente')).toHaveValue(url);
  expect(screen.queryByText('Pestaña del agente')).toBeNull();
});

it('avisa si la primera consulta de estado falla', async () => {
  vi.spyOn(agentApi, 'agentBrowser').mockImplementation(async (action) => {
    if (action === 'state') throw new Error('offline');
    return base;
  });
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  await waitFor(() => expect(addToast).toHaveBeenCalledWith({ type: 'error', message: expect.stringMatching(/estado del navegador/) }));
  addToast.mockClear();
});

it('coloca la página sobre su hueco, la retira al cerrarse y refleja lo que hace el agente', async () => {
  let notify: ((method: string, params: unknown) => void) | null = null;
  vi.spyOn(window.electronAPI, 'onNotify').mockImplementation((cb) => { notify = cb; return () => { notify = null; }; });
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue(base);
  const { unmount } = render(<AgentBrowserPanel onClose={vi.fn()} />);
  await waitFor(() => expect(call).toHaveBeenCalledWith('bounds', expect.objectContaining({ bounds: expect.objectContaining({ width: expect.any(Number) }) })));
  expect(screen.getByText('Aquí verás las páginas que abra el agente.')).toBeInTheDocument();
  const panel = screen.getByRole('complementary', { name: 'Navegador del agente' });
  expect(panel).toHaveClass('bg-[var(--bg-surface)]');
  expect(panel).not.toHaveClass('rounded-l-lg', 'border', 'border-r-0');
  for (const inset of ['mx-2.5', 'mb-2.5', 'rounded-xl', 'border']) {
    expect(screen.getByTestId('agent-browser-viewport')).not.toHaveClass(inset);
  }

  await act(async () => { notify?.('agent.browser', { ...base, open: true, url: 'https://es.wikipedia.org/wiki/Lima', can_go_back: true, reason: 'page' }); });
  expect(screen.getByLabelText('Dirección del navegador del agente')).toHaveValue('https://es.wikipedia.org/wiki/Lima');
  expect(screen.getByLabelText('Atrás')).toBeEnabled();
  expect(screen.queryByText('Aquí verás las páginas que abra el agente.')).not.toBeInTheDocument();
  expect(screen.queryByRole('progressbar', { name: 'Cargando la página' })).not.toBeInTheDocument();
  await act(async () => { notify?.('agent.browser', { ...base, open: true, loading: true, url: 'https://es.wikipedia.org/wiki/Lima', reason: 'page' }); });
  expect(screen.getByRole('progressbar', { name: 'Cargando la página' })).toBeInTheDocument();
  const reload = screen.getByRole('button', { name: 'Recargar' });
  expect(reload).toHaveAttribute('aria-busy', 'true');
  await act(async () => { notify?.('agent.browser', { ...base, open: true, reason: 'page' }); });
  expect(reload).toHaveAttribute('aria-busy', 'false');
  expect(screen.queryByRole('progressbar', { name: 'Cargando la página' })).not.toBeInTheDocument();

  unmount();
  expect(call).toHaveBeenLastCalledWith('bounds', { bounds: null });
});

it('mantiene la página acoplada al cambiar el estado o perder el foco de la ventana', async () => {
  let notify: ((method: string, params: unknown) => void) | null = null;
  vi.spyOn(window.electronAPI, 'onNotify').mockImplementation((cb) => { notify = cb; return () => { notify = null; }; });
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue({ ...base, open: true, docked: false });
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  await waitFor(() => expect(call).toHaveBeenCalledWith('bounds', expect.objectContaining({ bounds: expect.any(Object) })));
  await act(async () => { notify?.('agent.browser', { ...base, open: true, docked: true, reason: 'page' }); });
  await act(async () => { window.dispatchEvent(new Event('blur')); });
  expect(call).not.toHaveBeenCalledWith('bounds', { bounds: null });
});

it('retira el navegador fuera de pantalla y lo vuelve a acoplar al regresar', async () => {
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue(base);
  const { unmount } = render(<AgentBrowserPanel onClose={vi.fn()} />);
  const viewport = screen.getByTestId('agent-browser-viewport');
  const rect = new DOMRect(window.innerWidth, 80, 400, 500);
  const measure = vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(rect);
  await act(async () => { window.dispatchEvent(new Event('resize')); });
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('bounds', { bounds: null }));
  measure.mockReturnValue(new DOMRect(100, 80, 400, 500));
  await act(async () => { window.dispatchEvent(new Event('resize')); });
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('bounds', {
    bounds: expect.objectContaining({ x: 100, y: 80, width: 400, height: 500 }),
  }));
  unmount();
});

it('abre direcciones desde la barra y permite tomar y devolver el control', async () => {
  const call = vi.spyOn(agentApi, 'agentBrowser').mockImplementation(async (action, extra) => (
    action === 'control' ? { ...base, open: true, user_control: !!extra?.user } : { ...base, open: true, url: extra?.url ?? '' }
  ));
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  const input = screen.getByLabelText('Dirección del navegador del agente');
  fireEvent.change(input, { target: { value: 'example.com' } });
  await act(async () => { fireEvent.submit(input.closest('form')!); });
  expect(call).toHaveBeenCalledWith('open', { url: 'example.com', tab: 'agent' });

  fireEvent.click(screen.getByRole('button', { name: 'Más opciones del navegador' }));
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Tomar el control/ })); });
  expect(call).toHaveBeenCalledWith('control', { user: true, tab: 'agent' });
  expect(screen.getByRole('status')).toHaveTextContent('Tienes el control');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Devolver' })); });
  expect(call).toHaveBeenCalledWith('control', { user: false, tab: 'agent' });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('avisa de la espera humana y permite liberarla', async () => {
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue({
    ...base, open: true, url: 'https://example.com', busy_until: Date.now() + 4000, busy_reason: 'user_input',
  });
  const { unmount } = render(<AgentBrowserPanel onClose={vi.fn()} />);
  expect(await screen.findByText(/El agente espera porque usaste la página/)).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Permitir al agente' })); });
  expect(call).toHaveBeenCalledWith('allow', { tab: 'agent' });
  unmount();
});

it('toma el control y continúa en la pestaña del encargo', async () => {
  const call = vi.spyOn(agentApi, 'agentBrowser').mockImplementation(async (action, extra) => ({
    ...base, open: true, user_control: action === 'control' && extra?.user === true,
  }));
  render(<AgentBrowserPanel onClose={vi.fn()} handoverCallId="paso-manual" />);
  const take = await screen.findByRole('button', { name: 'Tomar el control' });
  await act(async () => { fireEvent.click(take); });
  expect(call).toHaveBeenCalledWith('control', { user: true, tab: 'agent' });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continuar' })); });
  expect(call).toHaveBeenCalledWith('control', { user: false, tab: 'agent' });
  expect(screen.queryByRole('button', { name: 'Tomar el control' })).not.toBeInTheDocument();
});

const tab = (id: string, extra: Partial<NonNullable<AgentBrowserState['tabs']>[number]> = {}) => ({
  id, label: id === 'agent' ? 'Agente' : 'Nueva pestaña', open: false, url: '', title: '', loading: false,
  can_go_back: false, can_go_forward: false, user_control: false, busy_until: 0, busy_reason: '' as const, active: false, ...extra,
});

it('devuelve el control a la conversación seleccionada', async () => {
  const state: AgentBrowserState = {
    ...base,
    open: true,
    active_tab: 'tab-2',
    busy_reason: 'control',
    tabs: [tab('agent', { label: 'Agente · Revisión', open: true }),
      tab('tab-2', { label: 'Conciliación', role: 'conversation', open: true, active: true, busy_reason: 'control' })],
  };
  const call = vi.spyOn(agentApi, 'agentBrowser').mockImplementation(async (action, extra) => ({
    ...state, user_control: extra?.user === true, busy_reason: action === 'control' && !extra?.user ? '' : 'control',
  }));
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  const take = await screen.findByRole('button', { name: 'Tomar el control' });
  await act(async () => { fireEvent.click(take); });
  expect(call).toHaveBeenCalledWith('control', { user: true, tab: 'tab-2' });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continuar' })); });
  expect(call).toHaveBeenCalledWith('control', { user: false, tab: 'tab-2' });
});

it('separa la pestaña fija del agente de las pestañas del usuario', async () => {
  const state: AgentBrowserState = {
    ...base,
    open: true,
    url: 'https://user.example',
    active_tab: 'user',
    tabs: [
      tab('agent', { open: true, url: 'https://agent.example', title: 'Docs' }),
      tab('user', { open: true, url: 'https://user.example', title: 'Mi página', active: true }),
    ],
  };
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue(state);
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  expect(await screen.findByRole('tablist', { name: 'Pestañas del navegador' })).toBeInTheDocument();
  expect(await screen.findByRole('tab', { name: 'Mi página' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByRole('button', { name: 'Cerrar Agente: Docs' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Más opciones del navegador' }));
  expect(screen.queryByRole('menuitem', { name: /Tomar el control/ })).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Agente: Docs' })); });
  expect(call).toHaveBeenCalledWith('tab', { tab: 'agent' });
});

it('abre y cierra pestañas del usuario con un tope', async () => {
  const empty: AgentBrowserState = { ...base, active_tab: 'tab-1', tabs: [tab('agent'), tab('tab-1', { active: true })] };
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue(empty);
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  expect(await screen.findByText('Explorar la web')).toBeInTheDocument();
  expect(screen.getByText('Busca algo o escribe una URL para abrir un sitio.')).toBeInTheDocument();
  expect(screen.getByLabelText('Dirección del navegador del agente')).toHaveAttribute('placeholder', 'Busca o escribe una URL');

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Nueva pestaña' })); });
  expect(call).toHaveBeenCalledWith('new', {});
  expect(screen.getByLabelText('Dirección del navegador del agente')).toHaveFocus();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cerrar Nueva pestaña' })); });
  expect(call).toHaveBeenCalledWith('close', { tab: 'tab-1' });

  call.mockResolvedValue({ ...base, tabs: [tab('agent'), ...Array.from({ length: 8 }, (_, i) => tab(`tab-${i + 1}`))] });
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Agente' })); });
  expect(screen.getByRole('button', { name: 'Nueva pestaña' })).toBeDisabled();
});

it('reacopla la página antes de capturarla para anotar', async () => {
  const state: AgentBrowserState = {
    ...base,
    open: true,
    url: 'https://example.com',
    title: 'Example',
    tabs: [tab('agent', { open: true, url: 'https://example.com', title: 'Example', active: true })],
  };
  const calls: { action: string; extra?: { bounds?: unknown } }[] = [];
  let annotating = false;
  const call = vi.spyOn(agentApi, 'agentBrowser').mockImplementation(async (action, extra) => {
    calls.push({ action, extra });
    return state;
  });
  vi.spyOn(agentApi, 'agentBrowserCapture').mockImplementation(async () => {
    if (annotating) calls.push({ action: 'capture' });
    return { png_base64: 'iVBOR', width: 800, height: 600, url: 'https://example.com', title: 'Example' };
  });
  render(<AgentBrowserPanel onClose={vi.fn()} onAnnotate={vi.fn()} />);
  await waitFor(() => expect(call).toHaveBeenCalledWith('state'));
  vi.spyOn(screen.getByTestId('agent-browser-viewport'), 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(600, 80, 400, 500));
  fireEvent.click(screen.getByRole('button', { name: 'Más opciones del navegador' }));
  const annotateItem = await screen.findByRole('menuitem', { name: 'Anotar la página' });
  expect(annotateItem).toBeEnabled();
  annotating = true;
  const marker = calls.length;
  await act(async () => { fireEvent.click(annotateItem); });
  await waitFor(() => expect(calls.some(({ action }) => action === 'capture')).toBe(true));
  const afterClick = calls.slice(marker);
  const captureAt = afterClick.findIndex(({ action }) => action === 'capture');
  expect(captureAt).toBeGreaterThan(0);
  expect(afterClick.slice(0, captureAt).some(({ action, extra }) => action === 'bounds' && extra?.bounds)).toBe(true);
});

it('congela la página mientras el menú la tapa en vez de dejarla negra', async () => {
  const state: AgentBrowserState = { ...base, open: true, url: 'https://example.com', title: 'Example' };
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue(state);
  vi.spyOn(agentApi, 'agentBrowserCapture').mockResolvedValue({
    png_base64: 'iVBOR', width: 800, height: 600, url: state.url, title: state.title,
  });
  const box = (left: number, top: number, width: number, height: number) => ({
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
  }) as DOMRect;
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  await waitFor(() => expect(screen.getByLabelText('Dirección del navegador del agente')).toHaveValue('https://example.com'));
  vi.spyOn(screen.getByTestId('agent-browser-viewport'), 'getBoundingClientRect').mockReturnValue(box(600, 80, 400, 500));
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue(box(520, 60, 200, 160));

  await act(async () => { document.body.appendChild(menu); });
  const frozen = await screen.findByTestId('agent-browser-frozen');
  expect(frozen).toHaveAttribute('src', 'data:image/png;base64,iVBOR');
  expect(call).toHaveBeenLastCalledWith('bounds', { bounds: expect.objectContaining({ x: 600, y: 80 }), hidden: true });
  await act(async () => { menu.remove(); });
  await waitFor(() => expect(screen.queryByTestId('agent-browser-frozen')).not.toBeInTheDocument());
  expect(call).toHaveBeenLastCalledWith('bounds', { bounds: expect.objectContaining({ x: 600, y: 80 }) });
});

it('desacopla la página mientras un menú la tapa y la vuelve a colocar al cerrarse', async () => {
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue(base);
  const box = (left: number, top: number, width: number, height: number) => ({
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
  }) as DOMRect;
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  vi.spyOn(screen.getByTestId('agent-browser-viewport'), 'getBoundingClientRect').mockReturnValue(box(600, 80, 400, 500));
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue(box(520, 60, 200, 160));

  await act(async () => { document.body.appendChild(menu); });
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('bounds', { bounds: null }));
  await act(async () => { menu.remove(); });
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('bounds', { bounds: expect.objectContaining({ x: 600, y: 80 }) }));
});

it('desacopla la página con un diálogo montado dentro de la app, no solo en <body>', async () => {
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue(base);
  const box = (left: number, top: number, width: number, height: number) => ({
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
  }) as DOMRect;
  const { container } = render(<AgentBrowserPanel onClose={vi.fn()} />);
  vi.spyOn(screen.getByTestId('agent-browser-viewport'), 'getBoundingClientRect').mockReturnValue(box(600, 80, 400, 500));
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(box(0, 0, 1200, 800));

  await act(async () => { container.appendChild(dialog); });
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('bounds', { bounds: null }));
  await act(async () => { dialog.remove(); });
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('bounds', { bounds: expect.objectContaining({ x: 600, y: 80 }) }));
});

it('oculta el navegador sin capturarlo al ampliar un panel y lo recupera al cerrar', async () => {
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue({ ...base, open: true, url: 'https://example.com' });
  const { container } = render(<AgentBrowserPanel onClose={vi.fn()} />);
  await screen.findByDisplayValue('https://example.com');
  vi.spyOn(screen.getByTestId('agent-browser-viewport'), 'getBoundingClientRect').mockReturnValue(new DOMRect(640, 80, 360, 500));
  const viewer = document.createElement('div');
  viewer.className = 'agent-panel-viewer';
  viewer.setAttribute('role', 'dialog');
  vi.spyOn(viewer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1024, 768));
  await act(async () => { container.appendChild(viewer); });
  expect(call).toHaveBeenLastCalledWith('bounds', { bounds: expect.any(Object), hidden: true });
  expect(agentApi.agentBrowserCapture).not.toHaveBeenCalled();
  expect(screen.queryByText('Vista en pausa')).toBeNull();
  await act(async () => { viewer.remove(); });
  expect(call).toHaveBeenLastCalledWith('bounds', { bounds: expect.objectContaining({ x: 640 }) });
});

it('oculta la página cuando solo el fondo de una confirmación la cubre', async () => {
  const call = vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue({ ...base, open: true });
  const { container } = render(<AgentBrowserPanel onClose={vi.fn()} />);
  vi.spyOn(screen.getByTestId('agent-browser-viewport'), 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(640, 80, 360, 500));
  await waitFor(() => expect(call).toHaveBeenCalledWith('bounds', expect.any(Object)));
  const overlay = document.createElement('div');
  overlay.className = 'app-dialog-overlay';
  vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1024, 768));
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'alertdialog');
  vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(240, 260, 380, 150));
  overlay.appendChild(dialog);

  await act(async () => { container.appendChild(overlay); });
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('bounds', { bounds: expect.any(Object), hidden: true }));
  await act(async () => { overlay.remove(); });
  await waitFor(() => expect(call).toHaveBeenLastCalledWith('bounds', { bounds: expect.objectContaining({ x: 640 }) }));
});

it('elige el navegador del agente desde el menú y avisa cuando navega en una ventana aparte', async () => {
  vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue({ ...base, tabs: [] });
  const engines = vi.spyOn(agentApi, 'agentBrowserEngines').mockResolvedValue({
    engine: null, available: [{ id: 'chrome', label: 'Google Chrome' }, { id: 'edge', label: 'Microsoft Edge' }],
  });
  const choose = vi.spyOn(agentApi, 'agentBrowserSetEngine').mockResolvedValue({
    ...base, open: true, url: 'https://ejemplo.com', engine: { id: 'chrome', label: 'Google Chrome' }, tabs: [],
  });
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  expect(engines).not.toHaveBeenCalled();

  fireEvent.click(screen.getByLabelText('Más opciones del navegador'));
  const group = await screen.findByRole('group', { name: 'Navegador del agente' });
  const options = Array.from(group.querySelectorAll('[role="menuitemradio"]'));
  expect(options.map((option) => option.textContent)).toEqual(['Integrado', 'Google Chrome', 'Microsoft Edge']);
  expect(screen.getByRole('menuitemradio', { name: 'Integrado' })).toHaveAttribute('aria-checked', 'true');

  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Google Chrome' }));
  await waitFor(() => expect(choose).toHaveBeenCalledWith('chrome'));
  expect(await screen.findByText('El agente navega en Google Chrome')).toBeInTheDocument();
  expect(screen.getByText('Abre las páginas en una ventana aparte, con un perfil propio separado de tus perfiles.')).toBeInTheDocument();
  expect(screen.queryByText('Aquí verás las páginas que abra el agente.')).not.toBeInTheDocument();
  expect(screen.queryByRole('menu', { name: 'Opciones del navegador' })).not.toBeInTheDocument();
});

it('informa si no puede cambiar el navegador del agente', async () => {
  vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue(base);
  vi.spyOn(agentApi, 'agentBrowserEngines').mockResolvedValue({ engine: null, available: [{ id: 'chrome', label: 'Google Chrome' }] });
  vi.spyOn(agentApi, 'agentBrowserSetEngine').mockRejectedValue(new Error('Ese navegador no está instalado en este equipo'));
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  fireEvent.click(screen.getByLabelText('Más opciones del navegador'));
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Google Chrome' }));
  await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error',
    message: 'Ese navegador no está instalado en este equipo' })));
});

it('deja a Electron confirmar la sesión de Chrome una sola vez y respeta la cancelación', async () => {
  vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue(base);
  vi.spyOn(agentApi, 'agentBrowserEngines').mockResolvedValue({
    engine: null, available: [{ id: 'chrome', label: 'Google Chrome' }, { id: 'chrome-session', label: 'Mi sesión de Chrome' }],
  });
  const choose = vi.spyOn(agentApi, 'agentBrowserSetEngine').mockResolvedValue({
    ...base, engine: { id: 'chrome-session', label: 'Mi sesión de Chrome' },
  });
  choose.mockRejectedValueOnce(new Error('No se adjuntó la sesión de Chrome'));
  render(<AgentBrowserPanel onClose={vi.fn()} />);
  fireEvent.click(screen.getByLabelText('Más opciones del navegador'));
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Mi sesión de Chrome' }));
  await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ message: 'No se adjuntó la sesión de Chrome' })));
  expect(choose).toHaveBeenCalledExactlyOnceWith('chrome-session');
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByText('El agente navega en Mi sesión de Chrome')).toBeNull();

  fireEvent.click(screen.getByLabelText('Más opciones del navegador'));
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Mi sesión de Chrome' }));
  await waitFor(() => expect(choose).toHaveBeenCalledTimes(2));
  expect(confirm).not.toHaveBeenCalled();
  expect(await screen.findByText('El agente navega en Mi sesión de Chrome')).toBeInTheDocument();
  expect(screen.getByText('Usa su propia pestaña en tu Chrome, con tus sesiones; no ve tus otras pestañas.')).toBeInTheDocument();
});
