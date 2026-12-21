import { CalendarClock, Globe, Package, PanelRight, Paperclip, Wrench } from 'lucide-react';
import { type AgentProfile, type AgentSession } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import Button from '../ui/Button';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import MemoryMenu from './MemoryMenu';
import ConversationMenu from './ConversationMenu';
import { copyToast } from './CopyButton';
import type { useAgentTranscript } from './useAgentTranscript';
import type { useAgentTools } from './AgentTools';
import type { Dispatch, SetStateAction } from 'react';

type BotPanelControls = { open: boolean; toggle: () => void };

function visibleSession(session: AgentSession | null, showActions: boolean): AgentSession | null {
  return showActions ? session : null;
}

export function AgentConversationHeader({
  transcript,
  agentTools,
  session: selectedSession,
  sessionId,
  contextMenu,
  setTasksOpen,
  browserOpen,
  setBrowserOpen,
  profiles,
  sections,
  renameSession,
  removeSession,
  addToast,
  setIncognito,
  setAttentionInboxOpen,
  botPanel,
  showActions = true,
}: {
  transcript: ReturnType<typeof useAgentTranscript>;
  agentTools: ReturnType<typeof useAgentTools>;
  session: AgentSession | null;
  sessionId: string;
  contextMenu: ReturnType<typeof useAnchoredPopover<HTMLButtonElement, HTMLDivElement>>;
  setTasksOpen: (open: boolean) => void;
  browserOpen: boolean;
  setBrowserOpen: Dispatch<SetStateAction<boolean>>;
  profiles: AgentProfile[];
  sections: Record<string, string>;
  renameSession: (id: string, title: string) => Promise<void>;
  removeSession: (id: string) => Promise<void>;
  addToast: ReturnType<typeof useToast>['addToast'];
  setIncognito: (id: string, incognito: boolean) => Promise<void>;
  setAttentionInboxOpen: (open: boolean) => void;
  botPanel?: BotPanelControls;
  showActions?: boolean;
}) {
  const session = visibleSession(selectedSession, showActions);
  const { context, messages, transcriptView, setTranscriptView, setHistorySearchOpen, setCredentialsOpen, hasArtifacts, setArtifactShelfOpen } = transcript;
  const { toolsMenu, setToolsQuery, setToolsFilter, toolCount } = agentTools;
  return (
    <>
      {session && (
        <header className="flex min-h-11 shrink-0 items-center gap-x-2 px-3 pb-2 pt-2 max-sm:flex-wrap md:px-4 md:py-0">
          <div className="flex h-8 min-w-0 flex-1 items-center max-sm:basis-full md:pl-8">
            <span title={session.title} className="truncate text-base font-medium leading-relaxed text-[var(--text-primary)]">
              {session.title || 'Conversación'}
            </span>
          </div>
          <div className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
            {context?.files.some((file) => file.path !== context.workspace) && (
              <WithHoverTooltip label="Archivos y accesos">
                <Button
                  ref={contextMenu.triggerRef}
                  variant="none"
                  size="none"
                  aria-label="Archivos y accesos"
                  aria-haspopup="dialog"
                  aria-expanded={contextMenu.isOpen}
                  onClick={contextMenu.toggle}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
                >
                  <Paperclip size={14} />
                </Button>
              </WithHoverTooltip>
            )}
            {hasArtifacts && (
              <WithHoverTooltip label="Entregables">
                <button
                  type="button"
                  aria-label="Entregables"
                  onClick={() => setArtifactShelfOpen(true)}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
                >
                  <Package size={14} />
                </button>
              </WithHoverTooltip>
            )}
            <WithHoverTooltip label="Encargos programados">
              <button
                type="button"
                aria-label="Encargos programados"
                onClick={() => setTasksOpen(true)}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
              >
                <CalendarClock size={14} />
              </button>
            </WithHoverTooltip>
            <BrowserToggle open={browserOpen} setOpen={setBrowserOpen} />
            <MemoryMenu profiles={profiles} sections={sections} sessionId={sessionId} onTrialQueued={() => setTasksOpen(true)} />
            <WithHoverTooltip label="Herramientas del agente">
              <Button
                ref={toolsMenu.triggerRef}
                variant="none"
                size="none"
                aria-label="Herramientas del agente"
                aria-haspopup="dialog"
                aria-expanded={toolsMenu.isOpen}
                onClick={() => {
                  setToolsQuery('');
                  setToolsFilter('all');
                  toolsMenu.toggle();
                }}
                className="relative flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
              >
                <Wrench size={14} />
                {toolCount > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--accent-primary)] px-0.5 text-2xs font-semibold text-[var(--text-on-accent)]">
                    {toolCount}
                  </span>
                )}
              </Button>
            </WithHoverTooltip>
            <ConversationMenu
              session={session}
              messages={messages}
              view={transcriptView}
              hideReasoning
              onView={setTranscriptView}
              onRename={(title) => renameSession(session.id, title)}
              onDelete={() => void removeSession(session.id)}
              onCopied={(success) => addToast(copyToast(success, 'Conversación copiada'))}
              onIncognito={(incognito) => setIncognito(session.id, incognito)}
              onSearchMessages={() => setHistorySearchOpen(true)}
              onSaveSecret={() => setCredentialsOpen(true)}
              onOpenAttentionInbox={() => setAttentionInboxOpen(true)}
            />
            <BotPanelToggle controls={botPanel} />
          </div>
        </header>
      )}
    </>
  );
}

function BotPanelToggle({ controls }: { controls?: BotPanelControls }) {
  if (!controls) return null;
  const { open, toggle } = controls;
  return (
    <WithHoverTooltip label={open ? 'Ocultar el panel del agente' : 'Mostrar el panel del agente'}>
      <button
        type="button"
        aria-label="Panel del agente"
        aria-pressed={open}
        onClick={toggle}
        className={`flex size-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] ${open ? 'bg-[var(--bg-input)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}
      >
        <PanelRight size={14} />
      </button>
    </WithHoverTooltip>
  );
}

function BrowserToggle({ open, setOpen }: { open: boolean; setOpen: Dispatch<SetStateAction<boolean>> }) {
  return (
    <WithHoverTooltip label={open ? 'Cerrar el navegador del agente' : 'Abrir el navegador del agente'}>
      <button
        type="button"
        aria-label="Navegador del agente"
        aria-pressed={open}
        onClick={() => setOpen((value) => !value)}
        className={`flex size-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] ${open ? 'bg-[var(--bg-input)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}
      >
        <Globe size={14} />
      </button>
    </WithHoverTooltip>
  );
}
