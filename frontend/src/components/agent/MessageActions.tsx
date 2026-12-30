import { useCallback, useContext, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MemoryNavigation } from './MemoryOrigin';
import ConsultedDialog from './ConsultedDialog';
import { Brain, Copy, GitBranch, MoreHorizontal, Pencil, Reply, MessageSquareText } from 'lucide-react';
import { ConversationActions } from './conversationActions';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import { copyToast, writeClipboard } from './CopyButton';
import { ResponseContext, ResponseFeedback } from './ResponseFeedback';
import { MessageReplyContext } from './messageReply';

export default function MessageActions({
  text,
  side,
  enabled = true,
  messageId,
  entryId,
  children,
}: {
  text: string;
  side: 'user' | 'assistant';
  enabled?: boolean;
  messageId?: number;
  entryId?: number;
  children: ReactNode;
}) {
  const { addToast } = useToast();
  const reply = useContext(MessageReplyContext);
  const actions = useContext(ConversationActions);
  const canFork = !!actions && entryId !== undefined && entryId > 0;
  const id = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const point = useRef<{ x: number; y: number } | null>(null);
  const menuItem = useRef<HTMLButtonElement>(null);
  const user = side === 'user';
  const scope = useContext(ResponseContext);
  const [feedback, setFeedback] = useState(false);
  const navigation = useContext(MemoryNavigation);
  const [memory, setMemory] = useState(false);
  const canInspect = !user && navigation?.session && entryId !== undefined && entryId > 0;
  const canRate = !user && scope && messageId !== undefined;
  const label = user ? 'Opciones de tu mensaje' : 'Opciones de la respuesta';
  const positioner = useCallback(
    (anchor: DOMRect, popup: HTMLElement | null) => {
      const width = Math.min(canFork ? 238 : canRate ? 198 : 144, window.innerWidth - 16);
      const height = popup?.offsetHeight || 36;
      const dock = rowRef.current?.closest('.agent-conversation')?.querySelector('.agent-composer-dock');
      const bottom = Math.min(window.innerHeight - 8, (dock?.getBoundingClientRect().top ?? window.innerHeight) - 4);
      const rtl = rowRef.current && getComputedStyle(rowRef.current).direction === 'rtl';
      const alignRight = user === Boolean(rtl);
      const left = point.current?.x ?? (alignRight ? anchor.right - width : anchor.left);
      const below = point.current?.y ?? anchor.bottom + 4;
      const above = (point.current?.y ?? anchor.top - 4) - height;
      return {
        width,
        left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
        top: Math.max(8, below + height > bottom ? Math.min(above, bottom - height) : below),
      };
    },
    [user, canRate, canFork],
  );
  const menu = useAnchoredPopover({ positioner });
  const open = enabled && menu.isOpen;
  const ready = menu.position !== null;
  useLayoutEffect(() => {
    if (open && ready) menuItem.current?.focus({ preventScroll: true });
  }, [open, ready]);
  useLayoutEffect(() => {
    if (!enabled) menu.close();
  }, [enabled, menu.close]);

  function openMenu(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.target === event.currentTarget || window.getSelection()?.toString()) return;
    if (
      event.target instanceof Element &&
      event.target.closest('a, button, input, textarea, select, [contenteditable], [role="button"]')
    )
      return;
    event.preventDefault();
    point.current = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null;
    if (open) menu.updatePosition();
    else menu.open();
  }

  function copyMessage() {
    closeMenu();
    const report = (success: boolean) =>
      addToast({
        ...copyToast(success, user ? 'Mensaje copiado' : 'Respuesta copiada'),
        duration: success ? 2000 : undefined,
      });
    void writeClipboard(text).then(
      () => report(true),
      () => report(false),
    );
  }

  function closeMenu() {
    menu.close();
    menu.triggerRef.current?.focus({ preventScroll: true });
  }

  return (
    <div
      ref={rowRef}
      className="agent-message-row"
      data-message-side={side}
      data-can-reply={!!reply || undefined}
      onContextMenu={enabled ? openMenu : undefined}
    >
      {children}
      {canInspect && memory && <ConsultedDialog key={navigation.session} session={navigation.session}
        message={entryId} close={() => setMemory(false)} />}
      {canRate && feedback && <ResponseFeedback messageId={messageId} close={() => setFeedback(false)} />}
      <div className="agent-message-actions">
        {enabled && reply && (
          <Button
            variant="none"
            size="none"
            aria-label="Responder a este mensaje"
            title="Responder a este mensaje"
            className="agent-message-reply grid size-6 place-items-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-input)]"
            onClick={() => reply(text, side)}
          >
            <Reply size={15} aria-hidden="true" />
          </Button>
        )}
        {enabled && (
          <Button
            ref={menu.triggerRef}
            variant="none"
            size="none"
            aria-label={label}
            title={label}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => {
              point.current = null;
              menu.toggle();
            }}
            className="agent-message-menu-trigger grid size-6 place-items-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-input)] aria-expanded:bg-[var(--bg-input)]"
          >
            <MoreHorizontal size={15} aria-hidden="true" />
          </Button>
        )}
      </div>
      {open &&
        createPortal(
          <div
            ref={menu.popupRef}
            id={id}
            role="menu"
            aria-label={label}
            className="agent-bot-menu agent-message-menu fixed z-menu-raised"
            style={{
              top: menu.position?.top,
              left: menu.position?.left,
              width: menu.position?.width,
              visibility: ready ? 'visible' : 'hidden',
            }}
            onBlur={(event) => {
              if (event.relatedTarget !== menu.triggerRef.current && !event.currentTarget.contains(event.relatedTarget))
                menu.close();
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              closeMenu();
            }}
          >
            <button ref={menuItem} type="button" role="menuitem" className="agent-bot-menu-item" onClick={copyMessage}>
              <Copy aria-hidden="true" />
              Copiar
            </button>
            {user && canFork && <button type="button" role="menuitem" className="agent-bot-menu-item"
              onClick={() => { closeMenu(); actions.edit(entryId, text); }}>
              <Pencil aria-hidden="true" />Editar y reenviar
            </button>}
            {canFork && <button type="button" role="menuitem" className="agent-bot-menu-item"
              onClick={() => { closeMenu(); actions.fork(entryId); }}>
              <GitBranch aria-hidden="true" />Ramificar conversación
            </button>}
            {canInspect && <button type="button" role="menuitem" className="agent-bot-menu-item"
              onClick={() => { closeMenu(); setMemory(true); }}>
              <Brain aria-hidden="true" />Memoria usada
            </button>}
            {canRate && <button type="button" role="menuitem" className="agent-bot-menu-item"
              onClick={() => { closeMenu(); setFeedback(true); }}>
              <MessageSquareText aria-hidden="true" />Valorar respuesta
            </button>}
          </div>,
          document.body,
        )}
    </div>
  );
}
