import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  LayoutGrid,
  MessageSquarePlus,
  Minus,
  Monitor,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Smartphone,
  Sparkles,
  Tablet,
} from 'lucide-react';
import type { CanvasBoard } from '@/api/designApi';
import { HINT_STYLE, fragmentFromFrame, frameDocument } from '../canvas/canvasFrame';
import { linkTarget } from '../canvas/canvasPlayer';
import CommentPopover from './CommentPopover';
import { elementLabel, elementPath } from './elementRef';
import { ShareMenu } from './StudioMenus';

const TOOL_STYLE =
  'html.ds-comment *{cursor:crosshair!important}html.ds-edit *{cursor:text!important}[data-ds-hover]{outline:2px solid #2f6fed!important;outline-offset:1px}[contenteditable]{outline:2px solid #2f6fed!important;outline-offset:1px}';
type Tool = 'none' | 'comment' | 'edit';

export interface BoardComment {
  path: string;
  label: string;
  text: string;
}

type Viewport = 'desktop' | 'tablet' | 'mobile';
const VIEWPORTS: ReadonlyArray<[Viewport, string, string, typeof Monitor, number | null]> = [
  ['desktop', 'Escritorio', 'Vista previa al ancho del artboard', Monitor, null],
  ['tablet', 'Tableta', 'Vista previa de tableta a 820 de ancho', Tablet, 820],
  ['mobile', 'Móvil', 'Vista previa de móvil a 390 × 844', Smartphone, 390],
];
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2];

interface BoardViewerProps {
  name: string;
  board: CanvasBoard;
  boards: Record<string, CanvasBoard>;
  onOpenBoard: (name: string) => void;
  onOpenCanvas: () => void;
  onSaveHtml?: (name: string, html: string) => void;
  onVariants?: (name: string) => Promise<void>;
  onPresent: () => void;
  onExport: (name: string) => void;
  onExportPng?: (name: string) => void;
  onCopy: (name: string) => void;
  onComment?: (name: string, comment: BoardComment) => Promise<void>;
}

function clearHover(doc: Document) {
  doc.querySelectorAll('[data-ds-hover]').forEach((node) => node.removeAttribute('data-ds-hover'));
}

export default function BoardViewer(props: BoardViewerProps) {
  const {
    name,
    board,
    boards,
    onOpenBoard,
    onOpenCanvas,
    onPresent,
    onExport,
    onExportPng,
    onCopy,
    onComment,
    onSaveHtml,
    onVariants,
  } = props;
  const [tool, setTool] = useState<Tool>('none');
  const [target, setTarget] = useState<{ path: string; label: string; x: number; y: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const live = useRef({ tool, name, onSaveHtml });
  live.current = { tool, name, onSaveHtml };
  const [mode, setMode] = useState<'preview' | 'source'>('preview');
  const [viewport, setViewport] = useState<Viewport>('desktop');
  const [zoom, setZoom] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  const [reload, setReload] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const width = VIEWPORTS.find(([id]) => id === viewport)?.[4] ?? board.w;
  const height = viewport === 'mobile' ? 844 : board.h;
  const scale = zoom ?? fit;

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => setFit(Math.min(1, (body.clientWidth - 48) / width, (body.clientHeight - 48) / height) || 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [width, height, mode]);

  useEffect(() => {
    setZoom(null);
    setTarget(null);
  }, [name]);

  const step = (direction: 1 | -1) => {
    const index = ZOOMS.findIndex((z) => z >= scale - 0.001);
    const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (index < 0 ? ZOOMS.length - 1 : index) + direction))];
    setZoom(next);
  };

  const frameRef = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    const doc = frameRef.current?.contentDocument;
    doc?.documentElement.classList.toggle('ds-comment', tool === 'comment');
    doc?.documentElement.classList.toggle('ds-edit', tool === 'edit');
    if (doc) clearHover(doc);
    if (tool !== 'comment') setTarget(null);
    if (tool !== 'edit') (doc?.querySelector('[contenteditable]') as HTMLElement | null)?.blur();
  }, [tool]);

  const toggle = (next: Tool) => {
    setMode('preview');
    setTool((current) => (current === next ? 'none' : next));
  };

  const editText = (doc: Document, el: HTMLElement) => {
    if (el.hasAttribute('contenteditable')) return;
    const before = el.innerHTML;
    el.setAttribute('contenteditable', 'true');
    el.focus();
    el.addEventListener(
      'blur',
      () => {
        el.removeAttribute('contenteditable');
        if (el.innerHTML === before) return;
        clearHover(doc);
        live.current.onSaveHtml?.(live.current.name, fragmentFromFrame(doc));
      },
      { once: true },
    );
  };

  const wire = (frame: HTMLIFrameElement | null) => {
    frameRef.current = frame;
    const doc = frame?.contentDocument;
    if (!doc || !frame) return;
    doc.documentElement.classList.toggle('ds-comment', live.current.tool === 'comment');
    doc.documentElement.classList.toggle('ds-edit', live.current.tool === 'edit');
    let hovered: Element | null = null;
    doc.addEventListener('mouseover', (e) => {
      hovered?.removeAttribute('data-ds-hover');
      hovered = live.current.tool === 'none' ? null : (e.target as Element);
      hovered?.setAttribute('data-ds-hover', '');
    });
    doc.addEventListener('keydown', (e) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== 'Escape') return;
      if (el?.hasAttribute('contenteditable')) el.blur();
      else setTool('none');
    });
    doc.addEventListener('click', (e) => {
      e.preventDefault();
      const el = e.target as HTMLElement | null;
      const inside = el && el !== doc.body && el !== doc.documentElement;
      if (live.current.tool === 'edit') {
        if (inside) editText(doc, el);
        return;
      }
      if (live.current.tool === 'comment' && inside) {
        el.removeAttribute('data-ds-hover');
        const box = el.getBoundingClientRect();
        const scaleNow = frame.getBoundingClientRect().width / (frame.offsetWidth || 1);
        setTarget({
          path: elementPath(el),
          label: elementLabel(el),
          x: box.left * scaleNow,
          y: box.bottom * scaleNow + 6,
        });
        return;
      }
      const to = linkTarget(el?.closest?.('a')?.getAttribute('href'));
      if (to && boards[to]) onOpenBoard(to);
    });
  };

  return (
    <div className="ds-viewer">
      <div className="ds-viewer-toolbar" role="toolbar" aria-label={`Herramientas de ${name}`}>
        <div className="ds-seg" role="tablist" aria-label="Modo">
          <button type="button" role="tab" aria-selected={mode === 'preview'} onClick={() => setMode('preview')}>
            Vista previa
          </button>
          <button type="button" role="tab" aria-selected={mode === 'source'} onClick={() => setMode('source')}>
            Código fuente
          </button>
        </div>
        {(onComment || onSaveHtml) && (
          <div className="ds-seg" role="group" aria-label="Interacción">
            {onComment && (
              <button
                type="button"
                aria-pressed={tool === 'comment'}
                onClick={() => toggle('comment')}
                title="Pulsa un elemento y cuéntale al agente qué cambiar"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                Comentar
              </button>
            )}
            {onSaveHtml && (
              <button
                type="button"
                aria-pressed={tool === 'edit'}
                onClick={() => toggle('edit')}
                title="Pulsa un texto para reescribirlo aquí mismo"
              >
                <Pencil className="h-3.5 w-3.5" />
                Editar
              </button>
            )}
          </div>
        )}
        {onVariants && (
          <button
            type="button"
            className="ds-tool"
            disabled={asking}
            onClick={() => {
              setAsking(true);
              void onVariants(name).finally(() => setAsking(false));
            }}
            title="Pide al agente tres alternativas de este artboard"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Variantes
          </button>
        )}
        <span className="ds-grow" />
        <div className="ds-zoombox" role="group" aria-label="Zoom">
          <button
            type="button"
            className="ds-icon"
            aria-label="Reducir zoom"
            onClick={() => step(-1)}
            disabled={mode !== 'preview'}
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button type="button" className="ds-zoom" onClick={() => setZoom(null)} title="Ajustar a la ventana">
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="ds-icon"
            aria-label="Aumentar zoom"
            onClick={() => step(1)}
            disabled={mode !== 'preview'}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="ds-seg" role="radiogroup" aria-label="Vista previa del viewport">
          {VIEWPORTS.map(([id, label, hint, Icon]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={viewport === id}
              aria-label={label}
              title={hint}
              onClick={() => setViewport(id)}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ds-icon"
          aria-label="Recargar"
          title="Recargar"
          onClick={() => setReload((n) => n + 1)}
        >
          <RotateCw className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          className="ds-icon"
          aria-label="Abrir en el lienzo"
          title="Abrir en el lienzo"
          onClick={onOpenCanvas}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
        </button>
        <span className="ds-divider" />
        <button type="button" className="ds-tool" onClick={onPresent}>
          <Play className="h-3.5 w-3.5" />
          Presentar
        </button>
        <ShareMenu
          items={[
            ['Exportar como HTML independiente', () => onExport(name)],
            ...(onExportPng ? [['Exportar como PNG', () => onExportPng(name)] as [string, () => void]] : []),
            ['Copiar HTML', () => onCopy(name)],
          ]}
        />
      </div>
      <div ref={bodyRef} className="ds-viewer-body">
        {tool !== 'none' && mode === 'preview' && (
          <p className="ds-modehint" role="status">
            {tool === 'comment'
              ? 'Pulsa un elemento para comentarlo'
              : 'Pulsa un texto para reescribirlo; se guarda al salir del texto'}
            <button type="button" onClick={() => setTool('none')}>
              Salir · Esc
            </button>
          </p>
        )}
        {mode === 'preview' ? (
          <div className="ds-stage" style={{ width: width * scale, height: height * scale }}>
            <iframe
              key={`${reload}:${viewport}`}
              title={`Vista previa de ${name}`}
              sandbox="allow-same-origin"
              srcDoc={frameDocument(board.html, HINT_STYLE + TOOL_STYLE)}
              onLoad={(e) => wire(e.currentTarget)}
              style={{ width, height, transform: `scale(${scale})` }}
            />
            {target && onComment && (
              <CommentPopover
                key={target.path}
                label={target.label}
                x={Math.min(target.x, Math.max(0, width * scale - 280))}
                y={target.y}
                onCancel={() => setTarget(null)}
                onSend={async (text) => {
                  await onComment(name, { path: target.path, label: target.label, text });
                  setTarget(null);
                }}
              />
            )}
          </div>
        ) : (
          <pre className="ds-source" aria-label={`Código fuente de ${name}`}>
            <code>{board.html}</code>
          </pre>
        )}
      </div>
    </div>
  );
}
