import { useEffect, useId, useRef, useState } from 'react';
import type { AgentFilePreviewTarget } from '../../api/agentApi';
import {
  ArrowUp,
  CornerDownRight,
  FolderOpen,
  ListOrdered,
  Paperclip,
  Plus,
  Reply,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  agentApi,
  type AgentApprovalRules,
  type AgentPermissionMode,
  type AgentReasoningEffort,
  type AgentProfile,
  type AgentSession,
  type AgentSkill,
} from '../../api/agentApi';
import { type AiProviderSpec } from '../../api/aiProvidersApi';
import { useConversationDrafts } from './useConversationDrafts';
import Button from '../ui/Button';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import AgentComposerInput from './AgentComposerInput';
import ModelPicker from './ModelPicker';
import PermissionPicker from './PermissionPicker';
import ReasoningPicker from './ReasoningPicker';
import ContextUsage from './ContextUsage';
import ContextChips, { FileCard } from './ContextChips';
import type { useAgentTranscript } from './useAgentTranscript';
import type { useAgentMessageQueue } from './useAgentMessageQueue';
import type { useAgentComposerSuggestions } from './useAgentComposerSuggestions';
import { AgentComposerSuggestions } from './AgentComposerSuggestions';

function resumeControlVisible(canResume: boolean, canResumeSummary: boolean, running: boolean, pending: number) {
  return (canResume || canResumeSummary) && !running && pending === 0;
}

function resumeControlTitle(canResumeSummary: boolean) {
  return canResumeSummary ? 'Reintentar el resumen del contexto' : 'Reanudar el encargo desde el último punto';
}

function resumeSummaryOrTurn(
  canResumeSummary: boolean,
  sessionId: string,
  send: (correction?: boolean, suggestion?: string) => void,
) {
  if (canResumeSummary && sessionId) {
    void agentApi.agentSummaryResume(sessionId);
    return;
  }
  void send(false, 'Continúa el encargo pendiente');
}

export function AgentComposer({
  transcript,
  queue,
  suggestions,
  session,
  sessionId,
  removeFile,
  setWorkspace,
  drafts,
  draft,
  attachments,
  activeSkill,
  profiles,
  provider,
  readyProviders,
  providerLabel,
  model,
  modelBusy,
  permissionsBusy,
  reasoningBusy,
  globalRules,
  changeModel,
  changePermissions,
  changeFilePermission,
  changeReasoning,
  selectingWorkspace,
  selectWorkspace,
  setFilePreview,
  setBrowserOpen,
}: {
  transcript: ReturnType<typeof useAgentTranscript>;
  queue: ReturnType<typeof useAgentMessageQueue>;
  suggestions: ReturnType<typeof useAgentComposerSuggestions>;
  session: AgentSession | null;
  sessionId: string;
  removeFile: (path: string) => Promise<void>;
  setWorkspace: (path: string) => Promise<void>;
  drafts: ReturnType<typeof useConversationDrafts>;
  draft: string;
  attachments: ReturnType<typeof useConversationDrafts>['current']['attachments'];
  activeSkill: AgentSkill | null;
  profiles: AgentProfile[];
  provider: string;
  readyProviders: AiProviderSpec[];
  providerLabel: string;
  model: string;
  modelBusy: boolean;
  permissionsBusy: boolean;
  reasoningBusy: boolean;
  globalRules: AgentApprovalRules;
  changeModel: (next: { provider: string; model: string }) => Promise<void>;
  changePermissions: (mode: AgentPermissionMode) => Promise<void>;
  changeFilePermission: (rule: 'allow' | 'ask') => Promise<void>;
  changeReasoning: (effort: AgentReasoningEffort) => Promise<void>;
  selectingWorkspace: boolean;
  selectWorkspace: () => Promise<void>;
  setFilePreview: (preview: { sessionId: string; target: AgentFilePreviewTarget } | null) => void;
  setBrowserOpen: (open: boolean) => void;
}) {
  const {
    context,
    running,
    pending,
    usage,
    contextWindow,
    compactionThresholds,
    compacting,
    canResume,
    canResumeSummary,
  } = transcript;
  const {
    canAttach,
    attachFiles,
    send,
    deferSend,
    sending,
    stopping,
    canSendDraft,
    sendingCorrection,
    cancelTurn,
    attachToDraft,
  } = queue;
  const { draftRef, composer, autocomplete, listboxId, selectedOptionId, pickSuggestion } = suggestions;
  const { reply } = drafts.current;
  const workspace = context?.workspace ?? undefined;
  const [dragging, setDragging] = useState(false);

  const [composerOptionsOpen, setComposerOptionsOpen] = useState(false);
  const composerOptionsId = useId();
  const composerOptionsRef = useRef<HTMLButtonElement>(null);
  const composerPanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!composerOptionsOpen) return;
    const panel = composerPanelRef.current;
    const trigger = composerOptionsRef.current;
    if (!panel || !trigger) return;
    panel.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || panel.contains(target) || trigger.contains(target)) return;
      if (target.closest('[aria-modal="true"]')) return;
      if (
        [...panel.querySelectorAll('[aria-expanded="true"][aria-controls]')].some((control) =>
          document.getElementById(control.getAttribute('aria-controls') ?? '')?.contains(target),
        )
      )
        return;
      setComposerOptionsOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [composerOptionsOpen]);
  const working = running || pending.length > 0;
  const sendDisabled =
    (!sessionId && !provider) || !canSendDraft || modelBusy || stopping || (!working && sending) || selectingWorkspace;
  return (
    <>
      {session && (
        <ContextChips context={context} showFiles={false} onRemoveFile={removeFile} onSetWorkspace={setWorkspace} />
      )}
      {resumeControlVisible(canResume, canResumeSummary, running, pending.length) && (
        <div className="mb-2 flex justify-end">
          <Button
            variant="none"
            size="none"
            className="flex h-8 items-center rounded-full border border-[var(--border-subtle)] px-3 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:opacity-50"
            onClick={() => resumeSummaryOrTurn(canResumeSummary, sessionId, send)}
            disabled={sending || modelBusy || !sessionId}
            aria-label="Reanudar"
            title={resumeControlTitle(canResumeSummary)}
          >
            Reanudar
          </Button>
        </div>
      )}
      <div
        role="group"
        aria-label="Redactar mensaje"
        className="agent-composer relative border"
        data-dragging={dragging}
        onDragOver={(event) => {
          if (!canAttach || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          setDragging(false);
          void attachFiles([...event.dataTransfer.files]);
        }}
      >
        <AgentComposerSuggestions suggestions={suggestions} />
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
                draftRef.current?.focus();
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
        <div className="agent-composer-row">
          <AgentComposerInput
            ref={draftRef}
            value={draft}
            profiles={profiles}
            connectors={suggestions.connectors}
            onEdit={(text, caret) => {
              drafts.update(sessionId, () => ({ text }), true);
              composer.edited(caret);
            }}
            onMove={composer.moved}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files ?? []);
              if (!files.length) {
                for (const item of Array.from(event.clipboardData.items ?? [])) {
                  const file = item.kind === 'file' ? item.getAsFile() : null;
                  if (file) files.push(file);
                }
              }
              if (!files.length || !canAttach) return;
              event.preventDefault();
              void attachFiles(files);
            }}
            aria-controls={autocomplete ? listboxId : undefined}
            aria-activedescendant={selectedOptionId}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === 'Enter' && e.repeat && !e.shiftKey) {
                e.preventDefault();
                return;
              }
              if (composer.keyDown(e, pickSuggestion)) return;
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder={running || pending.length > 0 ? 'Añade una indicación…' : 'Escribe un mensaje…'}
          />
          <Button
            ref={composerOptionsRef}
            variant="none"
            size="none"
            className="agent-composer-toggle relative flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] aria-expanded:bg-[var(--bg-input)] aria-expanded:text-[var(--text-primary)]"
            aria-label="Opciones del mensaje"
            aria-expanded={composerOptionsOpen}
            aria-controls={composerOptionsId}
            aria-description={
              pending.length > 0
                ? `${pending.length} por aprobar`
                : session?.permission_mode === 'full'
                  ? 'Permisos: Acceso completo'
                  : undefined
            }
            title="Opciones del mensaje"
            onClick={() => setComposerOptionsOpen((open) => !open)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && composerOptionsOpen) {
                event.stopPropagation();
                setComposerOptionsOpen(false);
              }
            }}
          >
            <Plus size={16} className="agent-composer-toggle-icon" aria-hidden="true" />
            {(pending.length > 0 || session?.permission_mode === 'full') && (
              <span
                className="agent-composer-toggle-dot absolute right-1 top-1 size-2 rounded-full bg-[var(--accent-yellow)]"
                aria-hidden="true"
              />
            )}
          </Button>
          {readyProviders.length > 0 ? (
            <ModelPicker
              providers={readyProviders}
              value={{ provider: session?.provider ?? provider, model: session?.model ?? model }}
              onChange={(next) => void changeModel(next)}
              disabled={sending || modelBusy || reasoningBusy || running || stopping || pending.length > 0}
              compact
              className="agent-composer-model"
            />
          ) : (
            <span className="agent-composer-model px-2 text-sm text-[var(--text-muted)]">
              <span className="truncate">{session?.model || model || providerLabel || 'Proveedor IA'}</span>
            </span>
          )}
          <div className="agent-composer-actions flex items-center gap-1">
            {working && (
              <button
                type="button"
                className="agent-stop flex size-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50"
                onClick={() => void cancelTurn()}
                aria-label="Detener"
                disabled={stopping}
                title="Detener el turno"
              >
                <Square size={12} fill="currentColor" aria-hidden="true" />
              </button>
            )}
            <Button
              variant="none"
              size="none"
              className="agent-send flex size-8 shrink-0 items-center justify-center rounded-full"
              onClick={() => void send()}
              disabled={sendDisabled}
              aria-label="Enviar"
              title="Enviar (Intro)"
            >
              <ArrowUp size={16} aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div
          ref={composerPanelRef}
          id={composerOptionsId}
          hidden={!composerOptionsOpen}
          role="group"
          aria-label="Opciones del mensaje"
          className="agent-composer-options"
          onKeyDown={(event) => {
            if (
              event.key !== 'Escape' ||
              !(event.target instanceof Node) ||
              !event.currentTarget.contains(event.target)
            )
              return;
            event.stopPropagation();
            setComposerOptionsOpen(false);
            composerOptionsRef.current?.focus();
          }}
        >
          <div className="agent-composer-option-list">
            <Button
              variant="none"
              size="none"
              className="agent-composer-option"
              onClick={() => void attachToDraft(async () => (await agentApi.agentAttach('files')).attachments)}
              disabled={!canAttach}
              aria-label="Adjuntar archivos"
              aria-describedby={`${composerOptionsId}-attachment-note`}
            >
              <Paperclip size={16} aria-hidden="true" />
              <span className="agent-composer-option-name">Adjuntar archivos</span>
              <span className="agent-composer-option-detail" aria-hidden="true">Solo lectura</span>
              <span id={`${composerOptionsId}-attachment-note`} className="sr-only">Solo lectura para el agente</span>
            </Button>
            <div className="flex min-w-0 items-center gap-1">
              <Button
                variant="none"
                size="none"
                className="agent-composer-option flex-1"
                onClick={() => void selectWorkspace()}
                disabled={!sessionId || running || sending || selectingWorkspace}
                aria-label="Seleccionar carpeta de trabajo"
                aria-describedby={`${composerOptionsId}-workspace-note`}
                title={workspace}
              >
                <FolderOpen size={16} aria-hidden="true" />
                <span className="agent-composer-option-name">Carpeta de trabajo</span>
                <span id={`${composerOptionsId}-workspace-note`} className={workspace || selectingWorkspace ? 'agent-composer-option-detail' : 'sr-only'}>
                  {selectingWorkspace ? 'Seleccionando…' : workspace?.split(/[\\/]/).filter(Boolean).pop() || workspace || 'Sin seleccionar'}
                </span>
              </Button>
              {workspace && (
                <button
                  type="button"
                  className="flex size-8 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:opacity-50"
                  onClick={() => void removeFile(workspace)}
                  disabled={!sessionId || selectingWorkspace}
                  aria-label="Quitar la carpeta de trabajo"
                  title="Quitar la carpeta de trabajo y volver a los borradores"
                >
                  <X size={12} />
                </button>
              )}
            </div>
            {working && (
              <div className="agent-composer-option-group">
                <Button
                  variant="none"
                  size="none"
                  className="agent-composer-option"
                  onClick={() => void deferSend()}
                  disabled={sendDisabled || sending}
                >
                  <ListOrdered size={16} aria-hidden="true" />
                  Dejar para después
                </Button>
                <Button
                  variant="none"
                  size="none"
                  className="agent-composer-option"
                  onClick={() => void send(true)}
                  disabled={sendDisabled || sending || sendingCorrection}
                >
                  <CornerDownRight size={16} aria-hidden="true" />
                  {pending.length > 0 ? 'Indicar y rechazar aprobaciones' : 'Indicar ahora'}
                </Button>
              </div>
            )}
          </div>
          {(session || usage || compacting) && (
            <div className="agent-composer-option-group">
              {session && (
                <PermissionPicker
                  key={`permissions-${session.id}`}
                  value={session.permission_mode ?? 'auto'}
                  onChange={(mode) => void changePermissions(mode)}
                  onFileRuleChange={(rule) => void changeFilePermission(rule)}
                  disabled={permissionsBusy || modelBusy || running || stopping || pending.length > 0}
                  pending={pending.length}
                  rules={session.approval_rules ?? {}}
                  globalRules={globalRules}
                />
              )}
              {!!session?.reasoning_levels?.length && (
                <ReasoningPicker
                  key={`reasoning-${session.id}`}
                  levels={session.reasoning_levels}
                  value={session.reasoning_effort ?? 'low'}
                  model={session.model}
                  onChange={(effort) => void changeReasoning(effort)}
                  disabled={sending || reasoningBusy || modelBusy || running || stopping || pending.length > 0}
                />
              )}
              <ContextUsage
                usage={usage}
                contextWindow={contextWindow}
                thresholds={compactionThresholds}
                compacting={compacting}
              />
            </div>
          )}
        </div>
      </div>
    </>
  );
}
