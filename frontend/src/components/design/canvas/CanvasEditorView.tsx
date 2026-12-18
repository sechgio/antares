import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Frame, Maximize, Minus, Play, Plus, Redo2, StickyNote, Undo2 } from 'lucide-react';
import { api } from '@/api';
import type { DesignCanvas } from '@/api/designApi';
import { useDialog } from '@/hooks/useDialog';
import { CanvasEditor } from './canvasEditor';
import './select.css';
import './canvasEditor.css';

interface CanvasEditorViewProps {
  canvas: DesignCanvas;
  remote?: DesignCanvas | null;
  onEditor?: (editor: CanvasEditor | null) => void;
  onAsk?: (board: string, path: string, label: string, text: string) => Promise<void>;
  leading?: ReactNode;
  onSaved?: (canvas: DesignCanvas) => void;
}

export default function CanvasEditorView({ canvas, remote, leading, onSaved, onEditor, onAsk }: CanvasEditorViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<CanvasEditor | null>(null);
  const [status, setStatus] = useState('Cargando…');
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const onEditorRef = useRef(onEditor);
  onEditorRef.current = onEditor;
  const onAskRef = useRef(onAsk);
  onAskRef.current = onAsk;
  const canAsk = Boolean(onAsk);
  const { confirm } = useDialog();
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const editor = new CanvasEditor(root, canvas, {
      save: async (next, baseRevision) => {
        const res = await api.designCanvasSave(next, baseRevision);
        if (!res.conflict) onSavedRef.current?.(res.canvas);
        return res;
      },
      status: setStatus,
      confirmRemoveBoard: (name) => confirmRemoveBoard(confirmRef.current, name),
      view: (selection) => void api.designCanvasView(canvas.id, selection).catch(() => setStatus('No guardado: posición del lienzo')),
      ...(canAsk
        ? {
            ask: (board: string, path: string, label: string, text: string) =>
              onAskRef.current?.(board, path, label, text) ?? Promise.resolve(),
          }
        : {}),
    });
    editorRef.current = editor;
    onEditorRef.current?.(editor);
    return () => {
      onEditorRef.current?.(null);
      editor.dispose();
      editorRef.current = null;
    };
  }, [canvas.id]);

  useLayoutEffect(() => {
    if (remote && remote.id === canvas.id) editorRef.current?.reload(remote);
  }, [remote, canvas.id]);

  const run = (fn: (editor: CanvasEditor) => void) => () => {
    if (editorRef.current) fn(editorRef.current);
  };
  const editor = editorRef.current;
  const saveState = status.startsWith('No guardado')
    ? 'error'
    : status === 'Guardando…'
      ? 'saving'
      : status === 'Cambios sin guardar'
        ? 'dirty'
        : 'saved';

  return (
    <div ref={rootRef} className="cv-root" data-surface="design-canvas">
      <div className="cv-bar">
        {leading}
        <div className="cv-tools" role="group" aria-label="Insertar">
          <button
            type="button"
            className="cv-tool"
            onClick={run((e) => e.addBoard())}
            aria-label="Añadir artboard"
            title="Añadir artboard"
          >
            <Frame className="h-4 w-4" />
            <span>Artboard</span>
          </button>
          <button
            type="button"
            className="cv-tool"
            onClick={run((e) => e.addNote())}
            aria-label="Añadir nota"
            title="Añadir nota"
          >
            <StickyNote className="h-4 w-4" />
            <span>Nota</span>
          </button>
        </div>
        <span className="cv-sep" />
        <div className="cv-tools" role="group" aria-label="Historial">
          <button
            type="button"
            className="cv-tool"
            onClick={run((e) => e.undoLast())}
            disabled={!editor?.undo.length}
            aria-label="Deshacer"
            title="Deshacer (Ctrl + Z)"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="cv-tool"
            onClick={run((e) => e.redoLast())}
            disabled={!editor?.redo.length}
            aria-label="Rehacer"
            title="Rehacer (Ctrl + Shift + Z)"
          >
            <Redo2 className="h-4 w-4" />
          </button>
        </div>
        <span className="cv-grow" />
        <span className="cv-status" role="status" data-state={saveState} title={status}>
          {status}
        </span>
        <div className="cv-tools cv-zoombox" role="group" aria-label="Zoom">
          <button
            type="button"
            className="cv-tool"
            aria-label="Alejar"
            title="Alejar"
            onClick={run((e) => e.zoomBy(0.8))}
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span className="cv-zoom">100%</span>
          <button
            type="button"
            className="cv-tool"
            aria-label="Acercar"
            title="Acercar"
            onClick={run((e) => e.zoomBy(1.25))}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="cv-tool"
            aria-label="Ajustar"
            title="Ver todo (Shift + 1)"
            onClick={run((e) => e.fit())}
          >
            <Maximize className="h-3.5 w-3.5" />
          </button>
        </div>
        <button
          type="button"
          className="cv-tool cv-play"
          onClick={run((e) => e.player.playFrom(e.selBoard || e.index.order[0] || ''))}
          aria-label="Reproducir"
          title="Reproducir como prototipo"
        >
          <Play className="h-4 w-4" />
          <span>Reproducir</span>
        </button>
      </div>
      <div className="cv-view" data-testid="canvas-view">
        <div className="cv-world" />
        <div className="cv-pick" hidden />
      </div>
      <aside className="cv-panel" aria-label="Propiedades del lienzo" />
      <div className="cv-player" hidden role="dialog" aria-label="Reproducción">
        <div className="cv-hud">
          <button type="button" data-p="close" title="Cerrar (Esc)" aria-label="Cerrar">
            ✕
          </button>
          <button type="button" data-p="back" title="Volver (Retroceso)" aria-label="Volver">
            ↩
          </button>
          <span className="cv-ptitle" />
          <button type="button" data-p="prev" title="Anterior (←)" aria-label="Anterior">
            ‹
          </button>
          <span className="cv-pcount" />
          <button type="button" data-p="next" title="Siguiente (→)" aria-label="Siguiente">
            ›
          </button>
        </div>
        <div className="cv-stage" />
      </div>
    </div>
  );
}

export function confirmRemoveBoard(confirm: ReturnType<typeof useDialog>['confirm'], name: string): Promise<boolean> {
  return confirm({
    title: 'Eliminar artboard',
    description: `Se eliminará «${name}».`,
    confirmLabel: 'Eliminar',
    type: 'destructive',
  });
}
