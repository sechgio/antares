import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentPageArtifact } from '../../api/agentApi';
import PageArtifactCard from './PageArtifactCard';
import { useAgentPageFrame } from './PageFrame';
import { TablePanel } from './PanelRenderer';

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
  await act(async () => fireEvent.click(viewer.getByRole('button', { name: 'Copiar filas para Excel' })));
  expect(copy).toHaveBeenCalledWith(expect.stringContaining('1\tNorte\n'));
  expect(copy).toHaveBeenCalledWith(expect.stringContaining('510\tÚltima partida'));
  fireEvent.change(viewer.getByRole('textbox', { name: 'Filtrar filas' }), { target: { value: 'Última' } });
  expect(viewer.getAllByRole('row')).toHaveLength(2);
  expect(viewer.getByText('Última partida')).toBeInTheDocument();
  expect(viewer.queryByRole('navigation')).toBeNull();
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
