import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DesignCanvas } from '@/api/designApi';
import CanvasEditorView from './CanvasEditorView';
import { replaceBoardHtml } from './canvasActions';
import type { CanvasEditor } from './canvasEditor';

const designCanvasSave = vi.fn();
vi.mock('@/api', () => ({
  api: {
    designCanvasSave: (canvas: DesignCanvas) => designCanvasSave(canvas),
    designCanvasView: async () => ({ ok: true }),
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
  revision: 1,
  boards: { 'Home.html': { x: 0, y: 0, w: 390, h: 844, title: 'Inicio', html: '<p>hola</p>' } },
  order: ['Home.html'],
  notes: {},
};

describe('CanvasEditor ante un cambio simultáneo del agente', () => {
  it('guarda tu versión como copia y te avisa', async () => {
    const server = {
      ...canvas,
      revision: 2,
      boards: { 'Home.html': { ...canvas.boards['Home.html'], html: '<p>agente</p>' } },
    };
    designCanvasSave.mockReset();
    designCanvasSave.mockResolvedValueOnce({ conflict: true, canvas: server });
    designCanvasSave.mockImplementation(async (next: DesignCanvas) => ({ canvas: { ...next, revision: 3 } }));
    let editor: CanvasEditor | null = null;
    render(
      <CanvasEditorView
        canvas={canvas}
        onEditor={(e) => {
          editor = e;
        }}
      />,
    );
    act(() => replaceBoardHtml(editor!, 'Home.html', '<p>mío</p>'));

    await waitFor(() => expect(designCanvasSave).toHaveBeenCalledTimes(2), { timeout: 2000 });
    const saved = designCanvasSave.mock.calls[1][0] as DesignCanvas;
    expect(saved.boards['Home.html'].html).toBe('<p>agente</p>');
    expect(saved.boards['Home-mio.html'].html).toBe('<p>mío</p>');
    expect(await screen.findByText(/tu versión quedó debajo: Inicio \(mi edición\)/)).toBeInTheDocument();
  });
});
