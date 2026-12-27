import { Reply, Sparkles, X } from 'lucide-react';
import type { AgentFilePreviewTarget } from '../../api/agentApi';
import Button from '../ui/Button';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import { FileCard } from './ContextChips';
import type { useConversationDrafts } from './useConversationDrafts';

type Drafts = ReturnType<typeof useConversationDrafts>;

export function AgentDraftExtras({
  drafts,
  sessionId,
  attachments,
  activeSkill,
  focusInput,
  setBrowserOpen,
  setFilePreview,
}: {
  drafts: Drafts;
  sessionId: string;
  attachments: Drafts['current']['attachments'];
  activeSkill: Drafts['current']['skill'];
  focusInput: () => void;
  setBrowserOpen: (open: boolean) => void;
  setFilePreview: (preview: { sessionId: string; target: AgentFilePreviewTarget } | null) => void;
}) {
  const { reply } = drafts.current;
  return (
    <>
      {reply && (
        <div
          role="group"
          aria-label="Mensaje citado"
          className="mx-2 mt-2 flex min-w-0 items-center gap-2 rounded-lg bg-[var(--bg-input)] py-1.5 pl-2.5 pr-1.5"
        >
          <Reply size={14} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="truncate font-medium text-[var(--text-primary)]">{reply.author}</p>
            <p className="truncate text-[var(--text-secondary)]" title={reply.excerpt}>
              {reply.excerpt}
            </p>
          </div>
          <Button
            variant="ghost"
            size="none"
            aria-label="Quitar cita"
            title="Quitar cita"
            className="size-6 shrink-0"
            onClick={() => {
              drafts.update(sessionId, () => ({ reply: null }), true);
              focusInput();
            }}
          >
            <X size={13} aria-hidden="true" />
          </Button>
        </div>
      )}
      {activeSkill && (
        <div className="flex flex-wrap gap-2 px-3 pt-3" aria-label="Skill activa">
          <span className="flex max-w-[60%] items-center gap-1 rounded-full bg-[var(--bg-input)] py-0.5 pl-2 pr-1 text-xs text-[var(--text-secondary)]">
            <Sparkles size={12} />
            <span className="truncate">/{activeSkill.name}</span>
            <button
              type="button"
              className="rounded-full p-0.5 text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              aria-label={`Quitar la skill ${activeSkill.name}`}
              onClick={() => drafts.update(sessionId, () => ({ skill: null }), true)}
            >
              <X size={12} />
            </button>
          </span>
        </div>
      )}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-3" aria-label="Adjuntos">
          {attachments.map((item) => {
            return (
              <div key={item.id} className="agent-attachment relative min-w-0 max-w-full">
                <Button
                  variant="none"
                  size="none"
                  disabled={!sessionId || item.kind === 'folder'}
                  aria-label={`Previsualizar ${item.name}`}
                  title={item.name}
                  onClick={() => {
                    if (sessionId) {
                      setBrowserOpen(false);
                      setFilePreview({
                        sessionId,
                        target: { kind: 'attachment', id: item.id, name: item.name },
                      });
                    }
                  }}
                  className="flex w-[260px] max-w-full min-w-0 items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2.5 pr-4"
                >
                  <FileCard path={item.name} folder={item.kind === 'folder'} preview={item.preview} />
                </Button>
                <WithHoverTooltip label="Quitar archivo" placement="top" className="absolute -right-1.5 -top-1.5">
                  <button
                    type="button"
                    className="flex size-6 items-center justify-center rounded-full border border-[var(--border-medium)] bg-[var(--bg-surface)] text-[var(--text-secondary)] shadow-sm transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
                    aria-label={`Quitar ${item.name}`}
                    onClick={() => {
                      drafts.update(
                        sessionId,
                        (current) => ({
                          attachments: current.attachments.filter((a) => a.id !== item.id),
                        }),
                        true,
                      );
                    }}
                  >
                    <X size={12} />
                  </button>
                </WithHoverTooltip>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
