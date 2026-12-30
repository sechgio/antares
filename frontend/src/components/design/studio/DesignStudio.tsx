import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, FolderOpen, LayoutGrid, Loader2, MessageSquare, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { api } from '@/api';
import { agentApi } from '@/api/agentApi';
import { onNotify } from '@/api/core';
import type { DesignCanvas } from '@/api/designApi';
import AgentView from '@/components/agent/AgentView';
import { prefetchTranscript } from '@/components/agent/transcriptCache';
import { useDialog } from '@/hooks/useDialog';
import { claimShellShortcuts } from '@/hooks/useKeyboardShortcut';
import { useLocalStorageState } from '@/hooks/useLocalStorageState';
import { errorMessage } from '@/utils/errors';
import { downloadBase64Blob, downloadBase64Pdf } from '@/utils/pdfAssets';
import CanvasEditorView, { confirmRemoveBoard } from '../canvas/CanvasEditorView';
import { duplicateBoard, replaceBoardHtml } from '../canvas/canvasActions';
import type { AgentActivity } from '../canvas/canvasActivity';
import type { CanvasEditor } from '../canvas/canvasEditor';
import BoardViewer from './BoardViewer';
import { boardDocument, downloadText, ensureProjectSession, variantsMessage, type ProjectModel } from './designProject';
import StudioFiles from './StudioFiles';
import { commentMessage } from './elementRef';
import { ShareMenu, VersionsMenu } from './StudioMenus';

const CHANGED = 'design.canvas_changed';
const CHAT_MIN = 320;
const CHAT_MAX = 720;
type Tab = { kind: 'files' } | { kind: 'canvas' } | { kind: 'board'; name: string };

interface DesignStudioProps {
  canvasId: string;
  model: ProjectModel | null;
  modelReady?: boolean;
  onBack: () => void;
  onConfigureProvider?: () => void;
  onOpenModule?: (module: string, id?: string) => void;
}

const clampWidth = (value: number) => Math.min(CHAT_MAX, Math.max(CHAT_MIN, Math.round(value)));

function useChatWidth() {
  const [width, setWidth] = useLocalStorageState('design.chatWidth', {
    parse: (raw) => clampWidth(Number(raw) || 460),
    fallback: 460,
  });
  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const startX = e.clientX;
    const startWidth = width;
    const split = e.currentTarget.parentElement;
    split?.classList.add('is-resizing');
    const move = (ev: PointerEvent) => setWidth(clampWidth(startWidth + ev.clientX - startX));
    const up = () => {
      split?.classList.remove('is-resizing');
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      setWidth(clampWidth(width + (e.key === 'ArrowLeft' ? -16 : 16)));
    }
  };
  return { width, startDrag, onKey };
}

export default function DesignStudio({
  canvasId,
  model,
  modelReady = true,
  onBack,
  onConfigureProvider,
  onOpenModule,
}: DesignStudioProps) {
  const { confirm } = useDialog();
  const [canvas, setCanvas] = useState<DesignCanvas | null>(null);
  const [remote, setRemote] = useState<DesignCanvas | null>(null);
  const [sessionId, setSessionId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>({ kind: 'canvas' });
  const [compactChat, setCompactChat] = useState(false);
  const [tabs, setTabs] = useState<string[]>([]);
  const [chatOpen, setChatOpen] = useLocalStorageState('design.chatOpen', {
    parse: (raw) => raw !== 'false',
    fallback: true,
  });
  const chat = useChatWidth();
  const editorRef = useRef<CanvasEditor | null>(null);
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;

  useEffect(() => {
    let alive = true;
    setCanvas(null);
    setSessionId('');
    void api.designCanvasGet(canvasId).then(
      ({ canvas: loaded }) => {
        if (!alive) return;
        setCanvas(loaded);
        if (loaded.agentSessionId) prefetchTranscript(loaded.agentSessionId);
        if (loaded.order.length === 0) setTab({ kind: 'files' });
      },
      (err) => alive && setError(errorMessage(err, 'No se pudo abrir el proyecto')),
    );
    return () => {
      alive = false;
    };
  }, [canvasId]);

  const linking = useRef('');
  const loaded = canvas !== null;
  useEffect(() => {
    if (!loaded || tab.kind !== 'canvas') return;
    claimShellShortcuts('design', ['ctrl+0']);
    return () => claimShellShortcuts('design', null);
  }, [loaded, tab.kind]);

  useEffect(() => {
    if (!loaded || sessionId || linking.current === canvasId) return;
    const current = canvasRef.current;
    if (!current) return;
    if (!current.agentSessionId && !model?.provider) {
      if (modelReady) setError('Configura un proveedor IA en Ajustes para conversar con el agente de Design.');
      return;
    }
    linking.current = canvasId;
    void ensureProjectSession(current, model).then(
      (linked) => {
        if (!linked) {
          linking.current = '';
          setError('Configura un proveedor IA en Ajustes para conversar con el agente de Design.');
          return;
        }
        setError(null);
        setSessionId(linked.sessionId);
        setCanvas((prev) =>
          prev ? { ...prev, agentSessionId: linked.sessionId, revision: linked.canvas.revision } : linked.canvas,
        );
        setRemote(linked.canvas);
      },
      (err) => {
        linking.current = '';
        setError(errorMessage(err, 'No se pudo preparar la conversación del agente'));
      },
    );
  }, [loaded, sessionId, canvasId, model, modelReady]);

  useEffect(
    () =>
      onNotify((method, params) => {
        const change = params as (AgentActivity & { id?: string }) | null;
        if (method !== CHANGED || change?.id !== canvasId) return;
        editorRef.current?.activity.agent(change);
        void api.designCanvasGet(canvasId).then(
          ({ canvas: fresh }) => {
            setCanvas(fresh);
            setRemote(fresh);
          },
          () => setError('No se pudo actualizar el proyecto tras el cambio del agente.'),
        );
      }),
    [canvasId],
  );

  useEffect(() => {
    if (!canvas) return;
    setTabs((open) => open.filter((name) => canvas.boards[name]));
    setTab((current) => (current.kind === 'board' && !canvas.boards[current.name] ? { kind: 'files' } : current));
  }, [canvas]);

  const openBoard = useCallback((name: string) => {
    setTabs((open) => (open.includes(name) ? open : [...open, name]));
    setTab({ kind: 'board', name });
  }, []);

  const closeBoard = (name: string) => {
    setTabs((open) => open.filter((item) => item !== name));
    setTab((current) => (current.kind === 'board' && current.name === name ? { kind: 'files' } : current));
  };

  const exportBoard = (name: string) => {
    const board = canvas?.boards[name];
    if (board) downloadText(name, boardDocument(board.title || name, board.html, board.w, board.h));
  };

  const exportAll = () => {
    if (!canvas) return;
    const sections = canvas.order.map((name) => {
      const board = canvas.boards[name];
      return `<section style="margin:0 auto 48px;width:${board.w}px"><h2 style="font:600 14px system-ui;color:#666">${(board.title || name).replace(/[<>&]/g, '')}</h2><iframe title="${name}" style="border:0;width:${board.w}px;height:${board.h}px;background:#fff" srcdoc="${boardDocument(name, board.html, board.w, board.h).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe></section>`;
    });
    downloadText(
      `${canvas.title || 'lienzo'}.html`,
      `<!doctype html><html><head><meta charset="utf-8"><title>${canvas.title.replace(/[<>&]/g, '')}</title></head><body style="margin:0;padding:48px;background:#f4f4f3">${sections.join('')}</body></html>`,
    );
  };

  const exportPng = async (name: string) => {
    try {
      const { png_base64, filename } = await api.designCanvasExportPng(canvasId, name);
      downloadBase64Blob(png_base64, filename, 'image/png');
    } catch (err) {
      setError(errorMessage(err, 'No se pudo exportar el PNG'));
    }
  };

  const exportPdf = async () => {
    try {
      const { pdf_base64, filename } = await api.designCanvasExportPdf(canvasId);
      downloadBase64Pdf(pdf_base64, filename);
    } catch (err) {
      setError(errorMessage(err, 'No se pudo exportar el PDF'));
    }
  };

  const sending = useRef(false);
  const sendToAgent = async (message: string) => {
    if (!sessionId) throw new Error('La conversación del agente aún no está lista');
    if (sending.current) throw new Error('Ya hay un mensaje pendiente');
    sending.current = true;
    try {
      if (!await confirm({ title: 'Enviar al agente del proyecto', description: message, confirmLabel: 'Enviar' }))
        throw new Error('Envío cancelado');
      await agentApi.agentMessageSend(sessionId, message, crypto.randomUUID());
      setChatOpen(true);
    } finally {
      sending.current = false;
    }
  };

  const askAgent = (board: string, path: string, label: string, text: string) =>
    sendToAgent(commentMessage(board, path, label, text));

  const requestVariants = async (name: string) => {
    try {
      await sendToAgent(variantsMessage(name));
    } catch (err) {
      setError(errorMessage(err, 'No se pudieron pedir las variantes'));
    }
  };

  const duplicate = (name: string) => {
    const editor = editorRef.current;
    const copy = editor && duplicateBoard(editor, name);
    if (copy) void editor.flush();
  };

  const present = (name?: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.player.playFrom(name || editor.selBoard || editor.index.order[0] || '');
  };

  const restore = async (versionId: string) => {
    try {
      const restored = (await api.designCanvasRestore(canvasId, versionId)).canvas;
      setCanvas(restored);
      setRemote(restored);
    } catch (err) {
      setError(errorMessage(err, 'No se pudo restaurar la versión'));
    }
  };

  if (!canvas) {
    return (
      <div className="ds-studio" data-surface="design">
        <header className="ds-chrome">
          <button type="button" className="ds-icon" onClick={onBack} aria-label="Volver a proyectos">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <span className="ds-chrome-title">{error ?? 'Abriendo proyecto…'}</span>
        </header>
      </div>
    );
  }

  const board = tab.kind === 'board' ? canvas.boards[tab.name] : undefined;
  return (
    <div className="ds-studio" data-surface="design">
      <header className="ds-chrome">
        <button type="button" className="ds-icon" onClick={onBack} aria-label="Volver a proyectos" title="Proyectos">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <span className="ds-chrome-title" title={canvas.title}>
          {canvas.title}
        </span>
        <span className="ds-grow" />
        <button
          type="button"
          className="ds-icon ds-compact-switch"
          onClick={() => setCompactChat((open) => !open)}
          aria-label={compactChat ? 'Mostrar espacio de trabajo' : 'Mostrar chat del proyecto'}
          aria-pressed={compactChat}
        >
          {compactChat ? <LayoutGrid className="h-4 w-4" /> : <MessageSquare className="h-4 w-4" />}
        </button>
        <VersionsMenu
          load={async () => (await api.designCanvasHistory(canvasId)).versions}
          onRestore={(v) => void restore(v.versionId)}
        />
        <ShareMenu
          items={[
            ['Exportar lienzo como HTML', exportAll],
            ['Exportar como PDF', () => void exportPdf()],
          ]}
        />
      </header>
      {error && (
        <p className="ds-banner" role="alert">
          {error}
        </p>
      )}
      <div
        className={`ds-split${chatOpen ? '' : ' is-focus'}`}
        data-compact-pane={compactChat ? 'chat' : 'workspace'}
        style={{ '--ds-chat-w': `${chat.width}px` } as CSSProperties}
      >
        <aside className="ds-chat" aria-label="Chat del proyecto">
          {sessionId ? (
            <AgentView
              key={sessionId}
              pinnedSessionId={sessionId}
              onConfigureProvider={onConfigureProvider}
              onOpenModule={onOpenModule}
            />
          ) : (
            <p className="ds-empty">
              {error ? (
                'Sin conversación'
              ) : (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Preparando la conversación…
                </>
              )}
            </p>
          )}
        </aside>
        <div
          className="ds-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Ancho del chat"
          aria-valuemin={CHAT_MIN}
          aria-valuemax={CHAT_MAX}
          aria-valuenow={chat.width}
          tabIndex={0}
          onPointerDown={chat.startDrag}
          onKeyDown={chat.onKey}
        />
        <section className="ds-workspace" aria-label="Espacio de trabajo">
          <nav className="ds-tabs" role="tablist" aria-label="Pestañas del proyecto">
            <button
              type="button"
              className="ds-icon ds-desktop-switch"
              onClick={() => setChatOpen(!chatOpen)}
              aria-label={chatOpen ? 'Enfocar el espacio de trabajo' : 'Mostrar chat'}
              title={chatOpen ? 'Enfocar el espacio de trabajo' : 'Mostrar chat'}
            >
              {chatOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
            </button>
            <button
              type="button"
              role="tab"
              className="ds-tab"
              aria-selected={tab.kind === 'files'}
              onClick={() => setTab({ kind: 'files' })}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Archivos de diseño
            </button>
            <button
              type="button"
              role="tab"
              className="ds-tab"
              aria-selected={tab.kind === 'canvas'}
              onClick={() => setTab({ kind: 'canvas' })}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Lienzo
            </button>
            {tabs.map((name) => (
              <span key={name} className="ds-tab ds-tab-file" aria-selected={tab.kind === 'board' && tab.name === name}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab.kind === 'board' && tab.name === name}
                  onClick={() => setTab({ kind: 'board', name })}
                >
                  {name}
                </button>
                <button
                  type="button"
                  className="ds-tab-close"
                  aria-label={`Cerrar pestaña ${name}`}
                  onClick={() => closeBoard(name)}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </nav>
          <div className="ds-panes">
            <div className={`ds-pane${tab.kind === 'canvas' ? '' : ' is-hidden'}`}>
              <CanvasEditorView
                canvas={canvas}
                remote={remote}
                onAsk={askAgent}
                onEditor={(editor) => {
                  editorRef.current = editor;
                }}
                onSaved={(saved) =>
                  setCanvas((current) =>
                    current ? { ...current, ...saved, agentSessionId: current.agentSessionId } : saved,
                  )
                }
              />
            </div>
            {tab.kind === 'files' && (
              <div className="ds-pane">
                <StudioFiles
                  canvas={canvas}
                  onOpen={openBoard}
                  onDownload={exportBoard}
                  onDuplicate={duplicate}
                  onDelete={(name) => {
                    void confirmRemoveBoard(confirm, name).then((ok) => {
                      if (ok) editorRef.current?.removeBoard(name);
                    });
                  }}
                />
              </div>
            )}
            {tab.kind === 'board' && board && (
              <div className="ds-pane">
                <BoardViewer
                  name={tab.name}
                  board={board}
                  boards={canvas.boards}
                  onOpenBoard={openBoard}
                  onOpenCanvas={() => {
                    setTab({ kind: 'canvas' });
                    requestAnimationFrame(() => editorRef.current?.focusBoard(tab.name));
                  }}
                  onPresent={() => present(tab.name)}
                  onExport={exportBoard}
                  onExportPng={(name) => void exportPng(name)}
                  onComment={(name, comment) => askAgent(name, comment.path, comment.label, comment.text)}
                  onSaveHtml={(name, html) => {
                    const editor = editorRef.current;
                    if (!editor) return;
                    replaceBoardHtml(editor, name, html);
                    void editor.flush();
                  }}
                  onVariants={requestVariants}
                  onCopy={(name) => void navigator.clipboard?.writeText(canvas.boards[name]?.html ?? '')}
                />
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
