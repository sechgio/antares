import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignCanvas } from '@/api/designApi';
import CanvasEditorView from './CanvasEditorView';
import type { CanvasEditor } from './canvasEditor';

const designCanvasSave = vi.fn();
const designCanvasView = vi.fn(async () => ({ ok: true }));
vi.mock('@/api', () => ({
  api: {
    designCanvasSave: (canvas: DesignCanvas) => designCanvasSave(canvas),
    designCanvasView: (...args: unknown[]) => designCanvasView(...(args as [])),
  },
}));
vi.mock('@/hooks/useDialog', () => ({ useDialog: () => ({ confirm: vi.fn(async () => true) }) }));

const canvas: DesignCanvas = {
  version: 1,
  kind: 'canvas',
  id: 'c1',
  title: 'App',
  prompt: '',
  updatedAt: '',
  boards: { 'Home.html': { x: 0, y: 0, w: 390, h: 844, title: 'Inicio', html: '<p>hola</p>' } },
  order: ['Home.html'],
  notes: {},
};

describe('CanvasEditorView', () => {
  beforeEach(() => {
    designCanvasSave.mockReset();
    designCanvasSave.mockImplementation(async (next: DesignCanvas) => ({ canvas: next }));
  });

  it('monta cada artboard en un iframe aislado', () => {
    const { container } = render(<CanvasEditorView canvas={canvas} />);
    const frames = container.querySelectorAll('.cv-world iframe');
    expect(frames).toHaveLength(1);
    expect(frames[0].getAttribute('sandbox')).toBe('allow-same-origin');
    expect(screen.getByText('Inicio')).toBeInTheDocument();
  });

  it('solo sigue el recuadro de selección mientras hay algo seleccionado', async () => {
    const frame = vi.spyOn(window, 'requestAnimationFrame');
    let editor: CanvasEditor | null = null;
    const { container } = render(
      <CanvasEditorView
        canvas={canvas}
        onEditor={(e) => {
          editor = e;
        }}
      />,
    );
    await act(async () => {});
    const pick = container.querySelector('.cv-pick') as HTMLElement;
    expect(pick.hidden).toBe(true);
    expect(frame).not.toHaveBeenCalled();
    act(() => editor!.focusBoard('Home.html'));
    expect(pick.hidden).toBe(false);
    expect(frame).toHaveBeenCalledTimes(1);
    act(() => editor!.select(null));
    frame.mock.calls[0][0](0);
    expect(pick.hidden).toBe(true);
    expect(frame).toHaveBeenCalledTimes(1);
    frame.mockRestore();
  });

  it('al quitar un artboard no deja copias de un montaje anterior', async () => {
    const two: DesignCanvas = {
      ...canvas,
      boards: { ...canvas.boards, 'B.html': { x: 500, y: 0, w: 390, h: 844, title: 'B', html: '<p>b</p>' } },
      order: ['Home.html', 'B.html'],
    };
    let editor: CanvasEditor | null = null;
    const { container } = render(
      <StrictMode>
        <CanvasEditorView
          canvas={two}
          onEditor={(e) => {
            editor = e;
          }}
        />
      </StrictMode>,
    );
    await act(async () => {});
    act(() => editor!.removeBoard('B.html'));
    expect(container.querySelectorAll('.cv-world iframe')).toHaveLength(1);
  });

  it('guarda automáticamente al añadir un artboard y una nota', async () => {
    const onSaved = vi.fn();
    render(<CanvasEditorView canvas={canvas} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Añadir artboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Añadir nota' }));
    await waitFor(() => expect(designCanvasSave).toHaveBeenCalled(), { timeout: 2000 });
    const saved = designCanvasSave.mock.calls[designCanvasSave.mock.calls.length - 1]?.[0] as DesignCanvas;
    expect(saved.order).toEqual(['Home.html', 'Board.html']);
    expect(saved.boards['Home.html'].html).toContain('hola');
    expect(Object.values(saved.notes)[0]).toMatchObject({ text: 'Nota', fill: 'yellow' });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('guarda los cambios pendientes al cerrar', async () => {
    const { unmount } = render(<CanvasEditorView canvas={canvas} />);
    fireEvent.click(screen.getByRole('button', { name: 'Añadir nota' }));
    unmount();
    await waitFor(() => expect(designCanvasSave).toHaveBeenCalledTimes(1));
  });

  it('pide al agente un cambio sobre el elemento seleccionado', async () => {
    const onAsk = vi.fn(async () => {});
    const { container } = render(<CanvasEditorView canvas={canvas} onAsk={onAsk} />);
    const frame = container.querySelector('.cv-world iframe') as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<p>hola</p>';
    fireEvent.load(frame);
    fireEvent.click(doc.querySelector('p')!);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Pedir al agente' }), {
      target: { value: 'En negrita' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pedir al agente' }));
    await waitFor(() => expect(onAsk).toHaveBeenCalledWith('Home.html', 'p', '<p> «hola»', 'En negrita'));
    expect(await screen.findByText('Enviado al chat del agente')).toBeInTheDocument();
  });

  it('cuenta al agente qué tienes seleccionado y lo olvida al cerrar', async () => {
    designCanvasView.mockClear();
    const { container, unmount } = render(<CanvasEditorView canvas={canvas} />);
    const frame = container.querySelector('.cv-world iframe') as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<div><p>hola</p></div>';
    fireEvent.load(frame);
    fireEvent.click(doc.querySelector('p')!);
    await waitFor(() =>
      expect(designCanvasView).toHaveBeenCalledWith('c1', { board: 'Home.html', path: 'div > p', label: '<p> «hola»' }),
    );
    expect(designCanvasView).toHaveBeenCalledTimes(1);
    unmount();
    expect(designCanvasView).toHaveBeenLastCalledWith('c1', null);
  });

  it('no ofrece pedir al agente sin conversación', () => {
    const { container } = render(<CanvasEditorView canvas={canvas} />);
    const frame = container.querySelector('.cv-world iframe') as HTMLIFrameElement;
    frame.contentDocument!.body.innerHTML = '<p>hola</p>';
    fireEvent.load(frame);
    fireEvent.click(frame.contentDocument!.querySelector('p')!);
    expect(screen.queryByRole('button', { name: 'Pedir al agente' })).not.toBeInTheDocument();
  });

  it('inspecciona un elemento por secciones y guarda los estilos con unidades', async () => {
    const { container } = render(<CanvasEditorView canvas={canvas} />);
    const frame = container.querySelector('.cv-world iframe') as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<a href="" style="background: #14161a; color: rgb(255, 255, 255)">Únete al equipo</a>';
    fireEvent.load(frame);
    fireEvent.click(doc.querySelector('a')!);
    expect(screen.getByText('Únete al equipo', { selector: 'strong' })).toBeInTheDocument();
    for (const title of ['Contenido', 'Tipografía', 'Apariencia', 'Tamaño y espaciado'])
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Fondo' })).toHaveValue('#14161a');
    expect(screen.getByRole('textbox', { name: 'Color' })).toHaveValue('#ffffff');
    fireEvent.change(screen.getByRole('textbox', { name: 'Tamaño' }), { target: { value: '20' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Relleno arriba' }), { target: { value: '12' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Enlaza a' }), { target: { value: 'Home.html' } });
    fireEvent.click(screen.getByRole('button', { name: 'Centrar' }));
    await waitFor(() => expect(designCanvasSave).toHaveBeenCalled(), { timeout: 2000 });
    const html = (designCanvasSave.mock.calls.at(-1)![0] as DesignCanvas).boards['Home.html'].html;
    expect(html).toContain('font-size: 20px');
    expect(html).toContain('padding-top: 12px');
    expect(html).toContain('text-align: center');
    expect(html).toContain('href="Home.html"');
  });

  it('muestra relleno y trazo para los gráficos SVG', () => {
    const { container } = render(<CanvasEditorView canvas={canvas} />);
    const frame = container.querySelector('.cv-world iframe') as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"></circle></svg>';
    fireEvent.load(frame);
    fireEvent.click(doc.querySelector('circle')!);
    expect(screen.getByText('Gráfico · Inicio')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Jerarquía del elemento' })).toHaveTextContent('svgcircle');
    fireEvent.click(screen.getByRole('button', { name: 'svg' }));
    expect(screen.getByRole('button', { name: 'svg' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('textbox', { name: 'Relleno' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Tipografía' })).not.toBeInTheDocument();
  });

  it('deshace, rehace y mueve el artboard seleccionado con el teclado', async () => {
    let editor: import('./canvasEditor').CanvasEditor | null = null;
    render(
      <CanvasEditorView
        canvas={canvas}
        onEditor={(e) => {
          editor = e;
        }}
      />,
    );
    const press = (init: KeyboardEventInit) => act(() => editor!.onKey(new KeyboardEvent('keydown', init)));
    expect(screen.getByRole('button', { name: 'Deshacer' })).toBeDisabled();
    act(() => editor!.select(null, 'Home.html'));
    press({ key: 'ArrowRight', shiftKey: true });
    press({ key: 'ArrowDown' });
    expect(editor!.index.boards['Home.html']).toMatchObject({ x: 40, y: 8 });
    fireEvent.click(await screen.findByRole('button', { name: 'Deshacer' }));
    expect(editor!.index.boards['Home.html']).toMatchObject({ x: 40, y: 0 });
    press({ key: 'z', ctrlKey: true, shiftKey: true });
    expect(editor!.index.boards['Home.html']).toMatchObject({ x: 40, y: 8 });
    press({ key: 'z', ctrlKey: true });
    press({ key: 'z', ctrlKey: true });
    expect(editor!.index.boards['Home.html']).toMatchObject({ x: 0, y: 0 });
    expect(editor!.redo).toHaveLength(2);
    act(() => editor!.select(null, null, null));
    fireEvent.click(screen.getByRole('button', { name: 'Añadir nota' }));
    expect(editor!.redo).toHaveLength(0);
  });
});
