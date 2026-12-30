import { useContext, useState } from 'react';
import { GitBranch, MessagesSquare } from 'lucide-react';
import { ConversationActions } from './conversationActions';
import { createPortal } from 'react-dom';
import { Check, Copy, Minimize2, EyeOff, KeyRound, ListTodo, MoreHorizontal, Pencil, Search, Trash2, type LucideIcon } from 'lucide-react';
import type { AgentMessage, AgentSession } from '../../api/agentApi';
import type { TranscriptView } from './AgentTimeline';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import Button from '../ui/Button';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import MenuNameForm from './MenuNameForm';
import { writeClipboard } from './CopyButton';
import { QUESTION_SECONDS, setQuestionTimeout, useQuestionTimeout } from './questionPreference';

const VIEWS: { value: TranscriptView; label: string; hint: string }[] = [
  { value: 'normal', label: 'Normal', hint: 'Mensajes y archivos' },
  { value: 'thinking', label: 'Pensamiento', hint: 'Razonamiento abierto' },
  { value: 'verbose', label: 'Detallado', hint: 'Actividad y pasos' },
];

const ITEM = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-base text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-input)]';

function MenuAction({ icon: Icon, label, onSelect, close }: {
  icon: LucideIcon;
  label: string;
  onSelect?: () => void;
  close: () => void;
}) {
  if (!onSelect) return null;
  return (
    <button type="button" role="menuitem" className={ITEM} onClick={() => { close(); onSelect(); }}>
      <Icon size={14} className="text-[var(--text-secondary)]" /> {label}
    </button>
  );
}

export function conversationText(title: string, messages: AgentMessage[]): string {
  const lines = [`# ${title}`];
  for (const msg of messages) {
    if (msg.role === 'tool_result' || !msg.content) continue;
    lines.push('', `${msg.role === 'user' ? 'Tú' : 'Agente'}:`, msg.content);
  }
  return lines.join('\n');
}

function QuestionTimeoutAction({ close }: { close: () => void }) {
  const automatic = useQuestionTimeout();
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={automatic} className={ITEM}
      onClick={() => { setQuestionTimeout(!automatic); close(); }}>
      <Check size={14} className={automatic ? 'shrink-0' : 'invisible shrink-0'} aria-hidden="true" />
      <span>Continuar con supuestos
        <span className="block text-xs text-[var(--text-secondary)]">Formato, orden o presentación tras {QUESTION_SECONDS} s en todos los chats</span>
      </span>
    </button>
  );
}

function menuPosition(position: ReturnType<typeof useAnchoredPopover>['position']): React.CSSProperties {
  return position
    ? { top: position.top, left: position.left, visibility: 'visible' }
    : { top: -9999, left: -9999, visibility: 'hidden' };
}

function ForkAction({ messages, close }: { messages: AgentMessage[]; close: () => void }) {
  const actions = useContext(ConversationActions);
  const last = [...messages].reverse().find(message => message.id && !message.partial && !message.notice && message.role !== 'tool_result');
  const id = last?.id;
  if (!actions || !id) return null;
  return <>
    <MenuAction icon={GitBranch} label="Ramificar conversación" onSelect={() => actions.fork(id)} close={close} />
    <MenuAction icon={MessagesSquare} label="Chat lateral" onSelect={actions.sideChat} close={close} />
  </>;
}

export default function ConversationMenu({ session, messages, view, onView, onRename, onDelete, onCopied, onIncognito, hideReasoning = false, onSearchMessages, onSaveSecret, onOpenAttentionInbox, onCompact, compacting }: {
  session: AgentSession;
  messages: AgentMessage[];
  view: TranscriptView;
  hideReasoning?: boolean;
  onView: (view: TranscriptView) => void;
  onRename: (title: string) => Promise<void>;
  onDelete: () => void;
  onCopied: (success: boolean) => void;
  onIncognito?: (incognito: boolean) => Promise<void>;
  onSearchMessages?: () => void;
  onSaveSecret?: () => void;
  onOpenAttentionInbox?: () => void;
  onCompact?: () => void;
  compacting?: boolean;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const menu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    align: 'end', estimatedWidth: 280, estimatedHeight: 420, stopEscapePropagation: true,
  });

  const close = () => {
    setRenaming(null);
    menu.close();
  };

  return (
    <>
      <WithHoverTooltip label="Opciones de la conversación">
        <Button
          ref={menu.triggerRef}
          variant="none"
          size="none"
          aria-label="Opciones de la conversación"
          aria-haspopup="menu"
          aria-expanded={menu.isOpen}
          onClick={menu.toggle}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
        >
          <MoreHorizontal size={16} />
        </Button>
      </WithHoverTooltip>
      {menu.isOpen && createPortal(
        <div
          ref={menu.popupRef}
          role="menu"
          aria-label="Opciones de la conversación"
          className="fixed z-menu-raised max-h-[calc(100vh-16px)] w-[280px] overflow-y-auto rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-surface)] p-1.5 shadow-lg"
          style={menuPosition(menu.position)}
        >
          {renaming !== null ? (
            <MenuNameForm label="Nuevo nombre de la conversación" initial={renaming}
              onSave={onRename} onCancel={() => setRenaming(null)}
              onSaved={() => { close(); menu.triggerRef.current?.focus(); }} />
          ) : (
            <>
              <button type="button" role="menuitem" className={ITEM} onClick={() => setRenaming(session.title || '')}>
                <Pencil size={14} className="text-[var(--text-secondary)]" /> Renombrar
              </button>
              <button
                type="button"
                role="menuitem"
                className={ITEM}
                disabled={!messages.length}
                onClick={() => {
                  void writeClipboard(conversationText(session.title || 'Conversación', messages))
                    .then(() => onCopied(true), () => onCopied(false));
                  close();
                }}
              >
                <Copy size={14} className="text-[var(--text-secondary)]" /> Copiar conversación
              </button>
              <ForkAction messages={messages} close={close} />
              {onCompact && (
                <button type="button" role="menuitem" className={ITEM} disabled={compacting} onClick={() => { close(); onCompact(); }}>
                  <Minimize2 size={14} className="text-[var(--text-secondary)]" aria-hidden="true" />
                  {compacting ? 'Compactando el contexto…' : 'Compactar contexto'}
                </button>
              )}
              <MenuAction icon={Search} label="Buscar mensajes" onSelect={onSearchMessages} close={close} />
              <MenuAction icon={KeyRound} label="Guardar secreto" onSelect={onSaveSecret} close={close} />
              {onOpenAttentionInbox && (
                <button type="button" role="menuitem" className={ITEM} aria-haspopup="dialog"
                  onClick={() => { close(); onOpenAttentionInbox(); }}>
                  <ListTodo size={14} className="text-[var(--text-secondary)]" /> Tareas de los Bots
                </button>
              )}
              {onIncognito && (
                <button type="button" role="menuitemcheckbox" aria-checked={session.incognito === true} className={ITEM}
                  onClick={() => { void onIncognito(session.incognito !== true); close(); }}>
                  <EyeOff size={14} className="text-[var(--text-secondary)]" />
                  <span className="min-w-0 flex-1">Modo incógnito</span>
                  <span className="text-xs text-[var(--text-muted)]">{session.incognito === true ? 'activo' : 'inactivo'}</span>
                </button>
              )}
              <QuestionTimeoutAction close={close} />
              <div role="group" aria-label="Vista del chat" className="my-1 border-y border-[var(--border-subtle)] py-1">
                <p className="px-2.5 py-1 text-xs text-[var(--text-muted)]">Vista del chat</p>
                {VIEWS.filter((option) => !hideReasoning || option.value !== 'thinking').map((option) => (
                  <button key={option.value} type="button" role="menuitemradio" aria-checked={view === option.value} className={ITEM}
                    onClick={() => { onView(option.value); close(); }}>
                    <Check size={14} className={view === option.value ? 'text-[var(--text-secondary)]' : 'invisible'} aria-hidden="true" />
                    <span className="shrink-0">{option.label}</span>
                    <span className="ml-auto min-w-0 truncate pl-2 text-xs text-[var(--text-muted)]">
                      {option.hint}
                    </span>
                  </button>
                ))}
              </div>
              <button type="button" role="menuitem" className={`${ITEM} text-[var(--accent-red)]`} onClick={() => { close(); onDelete(); }}>
                <Trash2 size={14} /> Eliminar conversación
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
