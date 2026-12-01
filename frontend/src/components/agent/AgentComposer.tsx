import { useId, useRef, useState } from 'react';
import type { AgentFilePreviewTarget } from '../../api/agentApi';
import { ArrowUp, CornerDownRight, FolderOpen, ListOrdered, Paperclip, Plus, Sparkles, Square, X } from 'lucide-react';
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

function resumeControlVisible(
  canResume: boolean,
  canResumeSummary: boolean,
  running: boolean,
  pending: number,
) {
  return (canResume || canResumeSummary) && !running && pending === 0;
}

function resumeControlTitle(canResumeSummary: boolean) {
  return canResumeSummary
    ? 'Reintentar el resumen del contexto'
    : 'Reanudar el encargo desde el último punto';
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
  changeReasoning: (effort: AgentReasoningEffort) => Promise<void>;
  selectingWorkspace: boolean;
  selectWorkspace: () => Promise<void>;
  setFilePreview: (preview: { sessionId: string; target: AgentFilePreviewTarget } | null) => void;
  setBrowserOpen: (open: boolean) => void;
}) {
  const { context, running, pending, usage, contextWindow, compactionThresholds, compacting, canResume, canResumeSummary } = transcript;
  const {
    canAttach,
    attachFiles,
    send,
    sending,
    stopping,
    canSendDraft,
    sendingCorrection,
    cancelTurn,
    attachToDraft,
  } = queue;
  const { draftRef, composer, autocomplete, listboxId, selectedOptionId, pickSuggestion } = suggestions;
  const [dragging, setDragging] = useState(false);

  const [composerOptionsOpen, setComposerOptionsOpen] = useState(false);
  const composerOptionsId = useId();
  const composerOptionsRef = useRef<HTMLButtonElement>(null);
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
            className="flex h-8 items-center rounded-full border border-[var(--border-subtle)] px-3 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:opacity-50"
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
        className="agent-composer relative rounded-[20px] border bg-[var(--bg-elevated)]"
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
        {activeSkill && (
          <div className="flex flex-wrap gap-2 px-3 pt-3" aria-label="Skill activa">
            <span className="flex max-w-[60%] items-center gap-1 rounded-full bg-[var(--bg-input)] py-0.5 pl-2 pr-1 text-[11px] text-[var(--text-secondary)]">
              <Sparkles size={11} />
              <span className="truncate">/{activeSkill.name}</span>
              <button
                type="button"
                className="rounded-full p-0.5 text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                aria-label={`Quitar la skill ${activeSkill.name}`}
                onClick={() => drafts.update(sessionId, () => ({ skill: null }), true)}
              >
                <X size={10} />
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
                      className="flex size-5 items-center justify-center rounded-full border border-[var(--border-medium)] bg-[var(--bg-surface)] text-[var(--text-secondary)] shadow-sm transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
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
                      <X size={11} strokeWidth={2.25} />
                    </button>
                  </WithHoverTooltip>
                </div>
              );
            })}
          </div>
        )}
        <AgentComposerInput
          ref={draftRef}
          value={draft}
          profiles={profiles}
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
        <div className="flex min-w-0 items-center gap-1 px-2 pb-2 pt-0.5">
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
            <Plus size={16} strokeWidth={2} className="agent-composer-toggle-icon" aria-hidden="true" />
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
              className="agent-composer-model"
            />
          ) : (
            <span className="agent-composer-model px-2 text-xs text-[var(--text-muted)]">
              <span className="truncate">{session?.model || model || providerLabel || 'Proveedor IA'}</span>
            </span>
          )}
          {(running || pending.length > 0) && (
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                variant="ghost"
                size="none"
                className="size-8 rounded-full"
                aria-label="Dejar para después"
                onClick={() => void send()}
                disabled={!canSendDraft || modelBusy || stopping || sending}
                title="Dejar para después (Intro)"
              >
                <ListOrdered size={15} aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="none"
                className="size-8 rounded-full"
                aria-label="Indicar ahora"
                onClick={() => void send(true)}
                disabled={!canSendDraft || modelBusy || stopping || sending || sendingCorrection}
                title="Indicar ahora"
              >
                <CornerDownRight size={15} aria-hidden="true" />
              </Button>
            </div>
          )}
          {(running || pending.length > 0) && (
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
          {!running && pending.length === 0 && (
            <Button
              variant="none"
              size="none"
              className="agent-send flex size-8 shrink-0 items-center justify-center rounded-full"
              onClick={() => void send()}
              disabled={(!sessionId && !provider) || !canSendDraft || modelBusy || sending || selectingWorkspace}
              aria-label="Enviar"
              title="Enviar (Intro)"
            >
              <ArrowUp size={16} strokeWidth={2.5} aria-hidden="true" />
            </Button>
          )}
        </div>
        <div
          id={composerOptionsId}
          hidden={!composerOptionsOpen}
          role="group"
          aria-label="Opciones del mensaje"
          className="agent-composer-options flex flex-wrap items-center gap-0.5 rounded-b-[19px] border-t border-[var(--border-subtle)] px-2 py-1.5"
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
          <Button
            variant="none"
            size="none"
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:opacity-50"
            onClick={() => void attachToDraft(async () => (await agentApi.agentAttach('files')).attachments)}
            disabled={!canAttach}
            aria-label="Adjuntar archivos"
            title="Adjuntar archivos (solo lectura para el agente)"
          >
            <Paperclip size={14} aria-hidden="true" />
            <span>Adjuntar</span>
          </Button>
          <Button
            variant="none"
            size="none"
            className="flex h-7 min-w-7 max-w-44 shrink items-center justify-center gap-1.5 rounded-full px-2.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:opacity-50"
            onClick={() => void selectWorkspace()}
            disabled={!sessionId || running || sending || selectingWorkspace}
            aria-label="Seleccionar carpeta de trabajo"
            title={
              context?.workspace
                ? `Trabajar en ${context.workspace}. Haz clic para cambiar de carpeta`
                : 'Elegir dónde el agente leerá, creará y editará archivos y ejecutará comandos'
            }
          >
            <FolderOpen size={14} className="shrink-0" />
            <span className="truncate">
              {selectingWorkspace
                ? 'Seleccionando…'
                : context?.workspace?.split(/[\\/]/).filter(Boolean).pop() || 'Carpeta de trabajo'}
            </span>
          </Button>
          {context?.workspace && (
            <button
              type="button"
              className="-ml-1 flex size-6 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:opacity-50"
              onClick={() => {
                if (context.workspace) void removeFile(context.workspace);
              }}
              disabled={!sessionId || selectingWorkspace}
              aria-label="Quitar la carpeta de trabajo"
              title="Quitar la carpeta de trabajo y volver a los borradores"
            >
              <X size={12} />
            </button>
          )}
          {[session, usage, compacting].some(Boolean) && <span className="agent-composer-divider" aria-hidden="true" />}
          {session && (
            <PermissionPicker
              key={`permissions-${session.id}`}
              value={session.permission_mode ?? 'auto'}
              onChange={(mode) => void changePermissions(mode)}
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
          <span className="ml-auto" aria-hidden="true" />
          <ContextUsage
            usage={usage}
            model={session?.model ?? model}
            contextWindow={contextWindow}
            thresholds={compactionThresholds}
            compacting={compacting}
          />
        </div>
      </div>
    </>
  );
}
