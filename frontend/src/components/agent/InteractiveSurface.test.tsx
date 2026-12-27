import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentPageArtifact, type AgentPanel } from '../../api/agentApi';
import PageArtifactCard from './PageArtifactCard';
import { useAgentPageFrame } from './PageFrame';
import PanelRenderer, { TablePanel } from './PanelRenderer';

vi.mock('../../api/agentApi', () => ({ agentApi: { agentArtifactAction: vi.fn() } }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const artifact = {
  id: 'p1',
  kind: 'page',
  title: 'Seguimiento',
  files: [{ name: 'page.html', sha256: 'revision-1', mime: 'text/html', size: 12 }],
} as AgentPageArtifact;

function panel(type: string, props: AgentPanel['props']): AgentPanel {
  return { id: 'p', session_id: 's', call_id: 'c', type, props, status: 'open', response: null, created_at: 1 };
}

it('ignora atajos con modificadores y bloquea otras respuestas hasta terminar el envío', async () => {
  let finish!: () => void;
  const respond = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const choice = panel('choice', { prompt: 'Formato', options: ['PDF', 'Excel'] });
  render(<PanelRenderer panel={choice} sessionId="s" onRespond={respond} />);
  const pdf = screen.getByRole('button', { name: 'PDF' });
  fireEvent.keyDown(pdf, { key: '1', ctrlKey: true });
  fireEvent.keyDown(pdf, { key: '1', repeat: true });
  fireEvent.keyDown(pdf, { key: '1', isComposing: true });
  expect(respond).not.toHaveBeenCalled();
  fireEvent.keyDown(pdf, { key: '2' });
  fireEvent.keyDown(pdf, { key: '1' });
  expect(respond).toHaveBeenCalledExactlyOnceWith(choice, { choice: 'Excel' });
  expect(pdf).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Omitir Formato' })).toBeNull();
  await act(async () => finish());
  expect(pdf).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Omitir Formato' })).toBeEnabled();
});

it('conserva los campos del formulario al fallar la entrega y permite enviarlos de nuevo', async () => {
  const respond = vi.fn().mockRejectedValueOnce(new Error('La respuesta no llegó')).mockResolvedValueOnce(undefined);
  const form = panel('form', { title: 'Datos del informe', fields: [{ name: 'zona', label: 'Zona', type: 'text', required: true }] });
  render(<PanelRenderer panel={form} sessionId="s" onRespond={respond} />);
  const zona = screen.getByRole('textbox', { name: /Zona/ });
  fireEvent.change(zona, { target: { value: 'Norte' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('La respuesta no llegó');
  expect(zona).toHaveValue('Norte');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Enviar' })));
  expect(respond.mock.calls).toEqual([[form, { values: { zona: 'Norte' } }], [form, { values: { zona: 'Norte' } }]]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('ignora la carga de una revisión anterior y permite volver a abrir una página tras un fallo', async () => {
  const action = vi.mocked(agentApi.agentArtifactAction);
  let stale!: (result: { url: string }) => void;
  action.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        stale = resolve;
      }),
  );
  action.mockRejectedValueOnce(new Error('No disponible'));
  action.mockResolvedValueOnce({ url: 'about:blank' });
  const view = (sha256: string) => (
    <PanelRenderer
      panel={panel('page', { artifact_id: 'p', title: 'Informe', sha256 })}
      sessionId="s"
      onRespond={vi.fn()}
    />
  );
  const { rerender } = render(view('a'));
  rerender(view('b'));
  expect(await screen.findByRole('status')).toHaveTextContent('Esta versión de la página ya no está disponible');
  await act(async () => stale({ url: 'about:blank#anterior' }));
  expect(screen.queryByTitle('Informe')).toBeNull();
  rerender(view('c'));
  expect(await screen.findByTitle('Informe')).toHaveAttribute('src', 'about:blank');
  expect(screen.queryByRole('status')).toBeNull();
});

it('no solicita miniaturas fuera de pantalla, y abrir no depende de haber generado la miniatura', async () => {
  let show = () => {};
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        show = () =>
          this.callback(
            [{ isIntersecting: true, target } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      disconnect() {}
    },
  );
  const action = vi.mocked(agentApi.agentArtifactAction);
  action.mockResolvedValue({ html: '<p>Vista previa</p>' });
  render(<PageArtifactCard sessionId="session" artifact={artifact} />);
  expect(action).not.toHaveBeenCalled();

  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Abrir página Seguimiento' })));
  expect(action).toHaveBeenCalledTimes(1);
  expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'open', sha256: 'revision-1' }));
  act(show);
  const frame = await screen.findByTitle('Miniatura de Seguimiento');
  expect(frame).toHaveAttribute('sandbox', '');
  expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'preview', sha256: 'revision-1' }));
  expect(action).toHaveBeenCalledTimes(2);
});

it('comunica si falla la miniatura y sigue dejando abrir la página', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.mocked(agentApi.agentArtifactAction).mockRejectedValueOnce(new Error('Preview no disponible'));
  render(<PageArtifactCard artifact={artifact} sessionId="session" />);
  expect(await screen.findByText('Vista previa no disponible')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Abrir página Seguimiento' })).toBeEnabled();
});

it('avisa si falla el portapapeles y retira el aviso al copiar de nuevo', async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error('denegado')).mockResolvedValueOnce(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  render(<TablePanel props={{ columns: ['Zona'], rows: [['Norte']] }} />);
  const copy = screen.getByRole('button', { name: 'Copiar filas para Excel' });
  fireEvent.click(copy);
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo copiar al portapapeles');
  expect(copy).toHaveAccessibleName('Copiar filas para Excel');
  fireEvent.click(copy);
  expect(await screen.findByRole('button', { name: 'Filas copiadas' })).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('el visor pagina sin truncar y copiar conserva todas las filas filtradas', async () => {
  const copy = vi.fn(async (_text: string) => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: copy } });
  const rows = Array.from({ length: 510 }, (_, index) => [index + 1, index === 509 ? 'Última partida' : 'Norte']);
  render(<TablePanel props={{ title: 'Órdenes', columns: ['OT', 'Zona'], rows }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ver Órdenes a pantalla completa' }));
  const viewer = within(screen.getByRole('dialog'));
  expect(viewer.getAllByRole('row')).toHaveLength(51);
  for (let i = 0; i < 10; i += 1) fireEvent.click(viewer.getByRole('button', { name: 'Filas siguientes' }));
  expect(viewer.getByRole('status')).toHaveTextContent('501–510 de 510');
  expect(viewer.getByText('Última partida')).toBeInTheDocument();
  expect(viewer.getByRole('button', { name: 'Filas siguientes' })).toBeDisabled();
  fireEvent.click(viewer.getByRole('button', { name: 'Filas anteriores' }));
  expect(viewer.getByRole('status')).toHaveTextContent('451–500 de 510');
  expect(viewer.queryByText('Última partida')).toBeNull();
  await act(async () => fireEvent.click(viewer.getByRole('button', { name: 'Copiar filas para Excel' })));
  expect(copy).toHaveBeenCalledWith(expect.stringContaining('1\tNorte\n'));
  expect(copy).toHaveBeenCalledWith(expect.stringContaining('510\tÚltima partida'));
  fireEvent.change(viewer.getByRole('textbox', { name: 'Filtrar filas' }), { target: { value: 'Última' } });
  expect(viewer.getAllByRole('row')).toHaveLength(2);
  expect(viewer.getByText('Última partida')).toBeInTheDocument();
  expect(viewer.queryByRole('navigation')).toBeNull();
  fireEvent.change(viewer.getByRole('textbox', { name: 'Filtrar filas' }), { target: { value: '' } });
  expect(viewer.getByRole('status')).toHaveTextContent('1–50 de 510');
  expect(viewer.getByRole('button', { name: 'Filas anteriores' })).toBeDisabled();
});

it('ignora alturas repetidas de la misma página sin perder cambios reales', () => {
  const measured = vi.fn();
  function Frame() {
    const { clipSeat } = useAgentPageFrame('about:blank', 'Página', 'dark', measured);
    return <div ref={clipSeat} />;
  }
  render(<Frame />);
  const frame = screen.getByTitle<HTMLIFrameElement>('Página');
  const report = (height: number) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'antares-page-height', height },
      }),
    );
  act(() => {
    report(401.1);
    report(401.8);
    report(405);
  });
  expect(measured.mock.calls).toEqual([[402], [405]]);
  expect(frame.style.height).toBe('405px');
});
