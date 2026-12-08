import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignCanvas } from '@/api/designApi';
import CanvasEditorView from './CanvasEditorView';
import type { CanvasEditor } from './canvasEditor';

const designCanvasSave = vi.fn();
vi.mock('@/api', () => ({
  api: {
    designCanvasSave: (canvas: DesignCanvas) => designCanvasSave(canvas),
    designCanvasView: vi.fn(async () => ({ ok: true })),
  },
}));
vi.mock('@/hooks/useDialog', () => ({ useDialog: () => ({ confirm: vi.fn(async () => true) }) }));

const BODY =
  '<div data-id="hero" style="display: flex"><h1 data-id="title">Arc lamp</h1><p data-id="lead">Warm light</p></div>' +
  '<style>p{color:red}</style><footer data-id="foot">Pie</footer>';

const canvas: DesignCanvas = {
  version: 1,
  kind: 'canvas',
  id: 'c1',
  title: 'App',
  prompt: '',
  updatedAt: '',
  boards: { 'Home.html': { x: 0, y: 0, w: 390, h: 844, title: 'Inicio', html: BODY } },
  order: ['Home.html'],
  notes: {},
};

function mount(body = BODY) {
  let editor: CanvasEditor | null = null;
  const view = render(
    <CanvasEditorView
      canvas={canvas}
      onEditor={(e) => {
        editor = e;
      }}
    />,
  );
  const frame = view.container.querySelector('.cv-world iframe') as HTMLIFrameElement;
  const doc = frame.contentDocument!;
  doc.body.innerHTML = body;
  fireEvent.load(frame);
  return { ...view, frame, doc, editor: () => editor! };
}

const tree = () => screen.getByRole('tree', { name: 'Capas del artboard' });
const rowOf = (name: string) => within(tree()).getByText(name).closest('[role="treeitem"]') as HTMLElement;

describe('panel de capas del lienzo', () => {
  beforeEach(() => {
    designCanvasSave.mockReset();
    designCanvasSave.mockImplementation(async (next: DesignCanvas) => ({ canvas: next }));
  });

  it('lista las capas del artboard, selecciona desde el panel y comparte el hover con el lienzo', () => {
    const { doc, editor } = mount();
    act(() => editor().select(null, 'Home.html'));
    expect(
      within(tree())
        .getAllByRole('treeitem')
        .map((row) => row.getAttribute('aria-level')),
    ).toEqual(['1', '2', '2', '1']);
    expect(within(tree()).queryByText('style')).toBeNull();

    fireEvent.click(rowOf('Warm light'));
    expect(editor().sel).toBe(doc.querySelector('[data-id="lead"]'));
    expect(rowOf('Warm light')).toHaveAttribute('aria-selected', 'true');

    fireEvent.mouseEnter(rowOf('Pie'));
    expect(doc.querySelector('footer')).toHaveAttribute('data-cv-hover');
    fireEvent.mouseLeave(rowOf('Pie'));
    expect(doc.querySelector('footer')).not.toHaveAttribute('data-cv-hover');

    fireEvent.mouseOver(doc.querySelector('h1')!);
    expect(rowOf('Arc lamp')).toHaveClass('is-hover');
  });

  it('contrae y expande una rama', () => {
    const { editor } = mount();
    act(() => editor().select(null, 'Home.html'));
    const hero = within(tree()).getAllByRole('treeitem')[0];
    fireEvent.click(within(hero).getByRole('button', { name: 'Contraer capa' }));
    expect(within(tree()).getAllByRole('treeitem')).toHaveLength(2);
    fireEvent.click(within(within(tree()).getAllByRole('treeitem')[0]).getByRole('button', { name: 'Expandir capa' }));
    expect(within(tree()).getAllByRole('treeitem')).toHaveLength(4);
  });

  it('renombra una capa con doble clic y guarda el nombre sin marcas del editor', async () => {
    const { doc, editor } = mount();
    act(() => editor().select(null, 'Home.html'));
    fireEvent.mouseOver(doc.querySelector('h1')!);
    fireEvent.dblClick(rowOf('Arc lamp'));
    const input = screen.getByRole('textbox', { name: 'Nombre de la capa' });
    fireEvent.change(input, { target: { value: 'Titular' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(doc.querySelector('h1')).toHaveAttribute('data-name', 'Titular');
    expect(within(tree()).getByText('Titular')).toBeInTheDocument();
    await waitFor(() => expect(designCanvasSave).toHaveBeenCalled(), { timeout: 2000 });
    const calls = designCanvasSave.mock.calls;
    const html = (calls[calls.length - 1][0] as DesignCanvas).boards['Home.html'].html;
    expect(html).toContain('data-name="Titular"');
    expect(html).not.toContain('data-cv-');
    act(() => editor().undoLast());
    expect(editor().serialize('Home.html')).not.toContain('data-name');
  });

  it('recorre la selección con Enter, Tab, Shift + Tab y Escape', () => {
    const { doc, editor } = mount();
    act(() => editor().select(null, 'Home.html'));
    const key = (init: KeyboardEventInit) =>
      act(() => {
        fireEvent.keyDown(doc, init);
      });
    key({ key: 'Enter' });
    expect(editor().sel).toBe(doc.querySelector('[data-id="hero"]'));
    key({ key: 'Enter' });
    expect(editor().sel).toBe(doc.querySelector('h1'));
    key({ key: 'Tab' });
    expect(editor().sel).toBe(doc.querySelector('p'));
    key({ key: 'Tab' });
    expect(editor().sel).toBe(doc.querySelector('h1'));
    key({ key: 'Tab', shiftKey: true });
    expect(editor().sel).toBe(doc.querySelector('p'));
    key({ key: 'Escape' });
    expect(editor().sel).toBe(doc.querySelector('[data-id="hero"]'));
    act(() => editor().select(doc.querySelector('h1') as HTMLElement, 'Home.html'));
    key({ key: 'Enter' });
    expect(doc.querySelector('h1')).toHaveAttribute('contenteditable');
  });

  it('duplicar un elemento no copia sus ids de capa', () => {
    const { doc, editor } = mount();
    act(() => editor().select(doc.querySelector('[data-id="hero"]') as HTMLElement, 'Home.html'));
    fireEvent.click(screen.getByRole('button', { name: 'Duplicar elemento' }));
    expect(doc.querySelectorAll('[data-id="title"]')).toHaveLength(1);
    expect(doc.querySelectorAll('h1')).toHaveLength(2);
  });
});

describe('actividad del agente en el lienzo', () => {
  afterEach(() => vi.useRealTimers());

  it('resalta las capas que tocó el agente cuando llega su revisión y encuadra el artboard', async () => {
    vi.useFakeTimers();
    const { doc, frame, editor } = mount();
    const view = editor().view;
    Object.defineProperty(view, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(view, 'clientHeight', { value: 600, configurable: true });
    act(() => {
      editor().px = -5000;
      editor().applyView();
    });
    act(() => editor().activity.agent({ revision: 3, board: 'Home.html', layers: ['lead'] }));
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(doc.querySelector('[data-cv-flash]')).toBeNull();

    act(() =>
      editor().reload({
        ...canvas,
        revision: 3,
        boards: { 'Home.html': { ...canvas.boards['Home.html'], html: BODY.replace('Warm', 'Soft') } },
      }),
    );
    doc.body.innerHTML = BODY.replace('Warm', 'Soft');
    fireEvent.load(frame);
    expect(doc.querySelector('[data-id="lead"]')).toHaveAttribute('data-cv-flash');
    expect(editor().px).toBeGreaterThan(-5000);
    await act(() => vi.advanceTimersByTimeAsync(1600));
    expect(doc.querySelector('[data-cv-flash]')).toBeNull();
  });

  it('sin capas conocidas resalta el artboard entero', async () => {
    const { container, editor } = mount();
    act(() => editor().activity.agent({ board: 'Home.html', layers: ['nope'] }));
    await waitFor(() => expect(container.querySelector('.cv-board')).toHaveClass('cv-agent'));
  });
});
