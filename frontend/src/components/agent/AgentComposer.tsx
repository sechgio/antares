import type { FilePreviewRequest } from './filePreviewContext';
import { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowUp,
  AtSign,
  Command,
  Plug,
  CornerDownRight,
  FolderOpen,
  ListOrdered,
  Pause,
  Paperclip,
  Plus,
  Square,
  X,
} from 'lucide-react';
import {
  type AgentModelRef,
  type AgentFileRule,
  type AgentToolRule,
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
import { ResumeControl } from './ResumeControl';
import { AgentDraftExtras } from './AgentDraftExtras';
import AgentComposerInput from './AgentComposerInput';
import ModelPicker from './ModelPicker';
import PermissionPicker from './PermissionPicker';
import ReasoningPicker from './ReasoningPicker';
import { ContextPicker } from './ContextUsage';
import ContextChips from './ContextChips';
import type { useAgentTranscript } from './useAgentTranscript';
import type { useAgentMessageQueue } from './useAgentMessageQueue';
import type { useAgentComposerSuggestions } from './useAgentComposerSuggestions';
import { AgentComposerSuggestions } from './AgentComposerSuggestions';

function isPanelEscape(event: React.KeyboardEvent<HTMLDivElement>) {
  return event.key === 'Escape' && event.target instanceof Node && event.currentTarget.contains(event.target);
}

function resumeControlVisible(canResume: boolean, canResumeSummary: boolean, running: boolean, pending: number) {
  return (canResume || canResumeSummary) && !running && pending === 0;
}

function workspaceLabel(workspace: string | undefined | null, selectingWorkspace: boolean) {
  return selectingWorkspace ? 'Seleccionando…' : workspace?.split(/[\\/]/).filter(Boolean).pop() || workspace || 'Sin seleccionar';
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
  changeToolPermissions,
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
  changeModel: (next: AgentModelRef) => Promise<void>;
  changePermissions: (mode: AgentPermissionMode) => Promise<void>;
  changeToolPermissions: (rules: AgentToolRule[]) => Promise<boolean>;
  changeFilePermission: (rule: AgentFileRule) => Promise<void>;
  changeReasoning: (effort: AgentReasoningEffort) => Promise<void>;
  selectingWorkspace: boolean;
  selectWorkspace: () => Promise<void>;
  setFilePreview: (preview: FilePreviewRequest | null) => void;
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
    hardStopping,
    canSendDraft,
    sendingCorrection,
    cancelTurn,
    attachToDraft,
  } = queue;
  const { draftRef, composer, autocomplete, listboxId, selectedOptionId, pickSuggestion } = suggestions;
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
      const pickerId = panel.querySelector('[aria-expanded="true"][aria-controls]')?.getAttribute('aria-controls');
      if (pickerId && document.getElementById(pickerId)?.contains(target)) return;
      setComposerOptionsOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [composerOptionsOpen]);
  const working = running || pending.length > 0;
  const controlsBusy = working || modelBusy || stopping;
  const modelControlsBusy = controlsBusy || sending || reasoningBusy;
  const sendDisabled =
    (!sessionId && !provider) || !canSendDraft || modelBusy || stopping || (!working && sending) || selectingWorkspace;
  const showStop = working && (!canSendDraft || stopping);
  const stopFromMenu = (mode: 'hard' | 'graceful') => {
    setComposerOptionsOpen(false);
    draftRef.current?.focus();
    void cancelTurn(mode);
  };
  return (
    <>
      {compacting && !composerOptionsOpen && (
        <p role="status" className="mb-2 text-sm text-[var(--text-secondary)]">Compactando el contexto…</p>
      )}
      {session && (
        <ContextChips context={context} showFiles={false} onRemoveFile={removeFile} onSetWorkspace={setWorkspace} />
      )}
      {!working && !attachments.length && transcript.messagesSessionId === sessionId && transcript.messages[transcript.messages.length - 1]?.missing_file && (
        <Button variant="secondary" size="sm" className="mb-2" disabled={!canAttach}
          onClick={() => void attachToDraft(async () => (await agentApi.agentAttach('files')).attachments)}>
          Adjuntar el archivo
        </Button>
      )}
      {resumeControlVisible(canResume, canResumeSummary, running, pending.length) && (
        <ResumeControl canResumeSummary={canResumeSummary} sessionId={sessionId} send={send} disabled={sending || modelBusy} />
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
        <AgentDraftExtras
          drafts={drafts}
          sessionId={sessionId}
          attachments={attachments}
          activeSkill={activeSkill}
          focusInput={() => draftRef.current?.focus()}
          setBrowserOpen={setBrowserOpen}
          setFilePreview={setFilePreview}
        />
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
            placeholder={working ? 'Corrige la tarea en curso…' : 'Escribe un mensaje…'}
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
          <div className="agent-composer-actions flex items-center gap-1">
            {stopping && <span role="status" className="text-xs text-[var(--text-secondary)]">Deteniendo…</span>}
            <Button
              variant="none"
              size="none"
              className="agent-send flex size-8 shrink-0 items-center justify-center rounded-full"
              onClick={(event) => {
                if (event.detail > 1) return;
                if (showStop) void cancelTurn();
                else void send();
              }}
              onKeyDown={(event) => {
                if (event.repeat && event.key === 'Enter') event.preventDefault();
              }}
              disabled={showStop ? hardStopping : sendDisabled}
              aria-label={showStop ? 'Detener' : 'Enviar'}
              title={showStop ? 'Detener ahora' : 'Enviar (Intro)'}
            >
              {showStop
                ? <Square size={12} fill="currentColor" aria-hidden="true" />
                : <ArrowUp size={18} strokeWidth={2.25} aria-hidden="true" />}
            </Button>
          </div>
        </div>
        <div
          ref={composerPanelRef}
          id={composerOptionsId}
          hidden={!composerOptionsOpen}
          role="group"
          aria-label="Opciones del mensaje"
          className="agent-composer-options custom-scrollbar"
          onKeyDown={(event) => {
            const target = event.target;
            if (event.key === 'ArrowRight' && target instanceof HTMLButtonElement && event.currentTarget.contains(target)
              && target.matches('[aria-haspopup][aria-expanded="false"]')) {
              event.preventDefault();
              target.click();
              return;
            }
            if (!isPanelEscape(event)) return;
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
                  {workspaceLabel(workspace, selectingWorkspace)}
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
            <Button variant="none" size="none" className="agent-composer-option"
              onClick={() => { setComposerOptionsOpen(false); suggestions.connect(); }}>
              <Plug size={16} aria-hidden="true" />
              <span className="agent-composer-option-name">Conectar un servicio</span>
              <span className="agent-composer-option-detail">Cuentas y MCP</span>
            </Button>
            <Button variant="none" size="none" className="agent-composer-option"
              onClick={() => { setComposerOptionsOpen(false); suggestions.openMenu('/'); }}>
              <Command size={16} aria-hidden="true" />
              <span className="agent-composer-option-name">Comandos y skills</span>
              <kbd className="agent-composer-option-detail">/</kbd>
            </Button>
            <Button variant="none" size="none" className="agent-composer-option"
              onClick={() => { setComposerOptionsOpen(false); suggestions.openMenu('@'); }}>
              <AtSign size={16} aria-hidden="true" />
              <span className="agent-composer-option-name">Mencionar</span>
              <kbd className="agent-composer-option-detail" title="Archivos y personas">@</kbd>
            </Button>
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
                {!stopping && (
                  <Button variant="none" size="none" className="agent-composer-option"
                    onClick={() => stopFromMenu('graceful')}>
                    <Pause size={16} aria-hidden="true" />
                    Detener al terminar el paso actual
                  </Button>
                )}
                {!showStop && (
                  <Button variant="none" size="none" className="agent-composer-option"
                    onClick={() => stopFromMenu('hard')}>
                    <Square size={16} aria-hidden="true" />
                    Detener ahora
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="agent-composer-option-group">
            <ModelPicker
              compact
              className="agent-composer-model"
              providers={readyProviders}
              value={{ provider: session?.provider ?? provider, model: session?.model ?? model }}
              placeholder={readyProviders.length ? undefined : providerLabel || 'Sin proveedor IA'}
              onChange={(next) => void changeModel(next)}
              disabled={modelControlsBusy}
            />
            {session && (
              <PermissionPicker
                key={`permissions-${session.id}`}
                value={session.permission_mode ?? 'auto'}
                onChange={(mode) => void changePermissions(mode)}
                toolPermissions={{ sessionId: session.id, rules: session.tool_rules ?? [], onSave: changeToolPermissions }}
                onFileRuleChange={(rule) => void changeFilePermission(rule)}
                disabled={permissionsBusy || controlsBusy}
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
                disabled={modelControlsBusy}
              />
            )}
            <ContextPicker
              key={sessionId}
              onThreshold={sessionId ? transcript.changeThreshold : undefined}
              usage={usage}
              contextWindow={contextWindow}
              thresholds={compactionThresholds}
              compacting={compacting}
              onCompact={sessionId ? transcript.compactContext : undefined}
            />
          </div>
        </div>
      </div>
    </>
  );
}
