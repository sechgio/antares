import { startTransition, useEffect, useLayoutEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { ArrowDown } from 'lucide-react';
import {
  agentApi,
  type AgentChannel,
  type AgentContext,
  type AgentProfile,
  type AgentPanel,
  type AgentPanelResponse,
  type AgentApproval,
  type AgentSession,
} from '../../api/agentApi';
import { type AiProviderSpec } from '../../api/aiProvidersApi';
import TranscriptSearch from './TranscriptSearch';
import ArtifactShelf from './ArtifactShelf';
import Button from '../ui/Button';
import AgentAvatar from './AgentAvatar';
import { AgentCredentials } from './AgentCredentialsCard';
import { ArtifactList } from './ArtifactCard';
import QuestionCard from './QuestionCard';
import { STATUS_LABELS } from './ScheduledTaskHistory';
import { ApprovalCard, AssistantTurn, DaySeparator, MessageRow, dayLabel } from './AgentTimeline';
import { PlanCard } from './AgentPlanCard';
import AgentHandoffs from './AgentHandoffs';
import ActivityLabel, { ElapsedTime } from './ActivityLabel';
import { AgentProfileProposalCard, readProfileProposal, type AgentProfileProposal } from './AgentProfileProposalCard';
import { AgentConnectionRequestCard, readConnectionRequest } from './AgentConnectionRequestCard';
import { AgentChatIdeas } from './AgentProactive';
import type { useAgentTranscript } from './useAgentTranscript';

const FIRST_PAINT_TURNS = 4;

function useFirstShownTurn(sessionId: string, transcript: ReturnType<typeof useAgentTranscript>, showsContent: boolean) {
  const { earlier, historyTarget, listRef, turns } = transcript;
  const [completeSession, setCompleteSession] = useState('');
  const [firstPaint, setFirstPaint] = useState({ sessionId, turns: FIRST_PAINT_TURNS });
  const hasTurns = turns.length > 0;
  const paintTurns = firstPaint.sessionId === sessionId ? firstPaint.turns : FIRST_PAINT_TURNS;
  const showAll = earlier || historyTarget !== null || completeSession === sessionId;
  const firstShown = showAll ? 0 : Math.max(0, turns.length - paintTurns);
  useEffect(() => {
    if (!hasTurns || !showsContent) return;
    // El navegador pinta los turnos recientes entre estos dos callbacks.
    let finalFrame: number | undefined;
    const firstFrame = requestAnimationFrame(() => {
      finalFrame = requestAnimationFrame(() => startTransition(() => setCompleteSession(sessionId)));
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      if (finalFrame !== undefined) cancelAnimationFrame(finalFrame);
    };
  }, [sessionId, hasTurns, showsContent]);
  useLayoutEffect(() => {
    if (historyTarget !== null) setCompleteSession(sessionId);
    const list = listRef.current;
    if (showsContent && firstShown > 0 && list && list.clientHeight > 0 && list.scrollHeight <= list.clientHeight) {
      setFirstPaint({ sessionId, turns: paintTurns + FIRST_PAINT_TURNS });
    }
  }, [firstShown, historyTarget, listRef, paintTurns, sessionId, showsContent]);
  return firstShown;
}

function showChatPlan(transcript: ReturnType<typeof useAgentTranscript>, profiles: AgentProfile[], showHero: boolean) {
  if (showHero || transcript.changingSession) return false;
  return transcript.handoffs.length > 0 || (transcript.plan && (!transcript.compactTranscript || profiles.length > 0));
}

function assignableProfiles(session: AgentSession | null, profiles: AgentProfile[]) {
  return session?.incognito ? [] : profiles;
}

function TranscriptCredentials({
  session, earlier, context, messagesSessionId, open, onClose, onRefresh,
}: {
  session: AgentSession | null;
  open: boolean;
  onClose: () => void;
  earlier: boolean;
  context: AgentContext | null;
  messagesSessionId: string;
  onRefresh: () => void;
}) {
  if (!session || earlier) return null;
  return (
    <div className="custom-scrollbar mx-auto mb-2 max-h-[45%] w-full max-w-[800px] shrink-0 overflow-y-auto px-4">
      <AgentCredentials
        key={session.id}
        sessionId={session.id}
        passes={messagesSessionId === session.id ? context?.credential_passes ?? [] : []}
        open={open}
        onClose={onClose}
        onRefresh={onRefresh}
      />
    </div>
  );
}

export function AgentTranscript({
  transcript,
  admitting,
  session,
  sessionId,
  showHero,
  agentIdentity,
  readyProviders,
  onConfigureProvider,
  sessions,
  selectSession,
  undoEffect,
  respondPanelStable,
  planEvidenceAction,
  deciding,
  decide,
  decideWithRule,
  activeProfile,
  onOpenModule,
  profiles,
  acceptedProposals,
  onReviewProfile,
  onOpenProfile,
  decisions,
  onContinue,
}: {
  transcript: ReturnType<typeof useAgentTranscript>;
  admitting: boolean;
  session: AgentSession | null;
  sessionId: string;
  showHero: boolean;
  agentIdentity: ComponentProps<typeof AssistantTurn>['agent'];
  readyProviders: AiProviderSpec[];
  onConfigureProvider: (() => void) | undefined;
  sessions: AgentSession[];
  selectSession: (id: string) => void;
  undoEffect: (callId: string) => Promise<void>;
  respondPanelStable: (panel: AgentPanel, response: AgentPanelResponse) => Promise<void>;
  planEvidenceAction: NonNullable<ComponentProps<typeof PlanCard>['evidenceAction']>;
  deciding: { id: string; approved: boolean } | null;
  decide: (id: string, ok: boolean, opts?: Parameters<typeof agentApi.agentApprove>[1]) => Promise<void>;
  decideWithRule: (approval: AgentApproval, channel: AgentChannel, rule: 'allow' | 'deny') => Promise<void>;
  activeProfile: AgentProfile | null;
  onOpenModule: ((module: string, id?: string) => void) | undefined;
  profiles: AgentProfile[];
  acceptedProposals: Record<string, string>;
  onReviewProfile: (proposal: AgentProfileProposal) => void;
  onOpenProfile: (profile: AgentProfile) => Promise<void>;
  decisions: ReactNode;
  onContinue?: (text: string) => void;
}) {
  const {
    earlier,
    setArtifactShelfOpen,
    jumpToEnd,
    historySearchOpen,
    visitHistory,
    setHistorySearchOpen,
    credentialsOpen,
    setCredentialsOpen,
    artifactShelfOpen,
    artifacts,
    jumpToOrigin,
    listRef,
    onListScroll,
    before,
    historyBusy,
    loadingMessages,
    changingSession,
    messages,
    turns,
    turnArtifacts,
    turnPanels,
    messagesSessionId,
    transcriptView,
    compactTranscript,
    questionTurn,
    questions,
    reloadVisibleMessages,
    attention,
    plan,
    handoffs,
    running,
    messagesStale,
    pending,
    context,
    showJump,
    announcement,
  } = transcript;
  const showsContent = !(loadingMessages && (changingSession || !messages.length));
  const firstShown = useFirstShownTurn(sessionId, transcript, showsContent);

  const memoryOrigin = (sourceSession: string, message: number) => {
    if (sourceSession === sessionId) {
      void visitHistory(message);
      return;
    }
    transcript.setPendingTaskOrigin({ session: sourceSession, id: message, kind: 'message' });
    selectSession(sourceSession);
  };
  const liveSince = [...messages].reverse().find((message) => message.role === 'user')?.ts;
  const recipients = assignableProfiles(session, profiles);
  return (
    <>
      {session && earlier && (
        <div className="mx-auto flex w-full max-w-[880px] justify-end px-4">
          <Button size="sm" variant="ghost" onClick={jumpToEnd}>
            Volver a mensajes recientes
          </Button>
        </div>
      )}
      {session && historySearchOpen && (
        <TranscriptSearch
          key={session.id}
          sessionId={session.id}
          onJump={(id) => void visitHistory(id)}
          onClose={() => setHistorySearchOpen(false)}
        />
      )}
      {session && artifactShelfOpen && (
        <ArtifactShelf
          artifacts={artifacts}
          onClose={() => setArtifactShelfOpen(false)}
          onJump={(id) => {
            setArtifactShelfOpen(false);
            void jumpToOrigin('artifact', id);
          }}
        />
      )}
      <div
        ref={listRef}
        onScroll={onListScroll}
        role="region"
        aria-label="Mensajes"
        tabIndex={-1}
        className="custom-scrollbar min-h-0 flex-1 space-y-5 overflow-y-auto [scrollbar-gutter:stable_both-edges] px-4 pb-3 pt-3 [&>*]:mx-auto [&>*]:max-w-[880px]"
      >
        {firstShown === 0 && (earlier ? earlier.before : before) !== null && (
          <div className="flex justify-center">
            <Button size="sm" variant="ghost" disabled={historyBusy} onClick={() => void visitHistory()} pending={historyBusy} pendingLabel="Cargando…">
              Cargar mensajes anteriores
            </Button>
          </div>
        )}
        {!showsContent ? (
          <p role="status" className="py-8 text-center text-base text-[var(--text-secondary)]">
            Cargando conversación…
          </p>
        ) : showHero ? (
          <div className="flex h-full flex-col items-center justify-center gap-5 px-6 text-center">
            <AgentAvatar
              seed={agentIdentity?.seed ?? 'antares-agent'}
              mascot={agentIdentity?.mascot}
              color={activeProfile?.color}
              name={agentIdentity?.name ?? 'Agente de Antares'}
              size={64}
              isBot={agentIdentity?.isBot}
            />
            <div>
              <h2 className="text-xl font-medium leading-normal tracking-tight text-[var(--text-primary)]">
                {activeProfile ? activeProfile.name : '¿En qué trabajamos hoy?'}
              </h2>
              <p className="mx-auto mt-2 max-w-sm text-base leading-relaxed text-[var(--text-secondary)]">
                {readyProviders.length === 0
                  ? 'Configura un proveedor en «Proveedores» para empezar.'
                  : activeProfile?.description ||
                    'Puedo ayudarte a preparar informes, revisar documentos y organizar tu trabajo.'}
              </p>
            </div>
            {readyProviders.length === 0 && onConfigureProvider && (
              <Button size="sm" onClick={onConfigureProvider}>
                Configurar IA
              </Button>
            )}
          </div>
        ) : (
          turns.slice(firstShown).map((turn, index) => {
            const i = firstShown + index;
            const first = turn.role === 'user' ? turn.message : turn.messages[0];
            const label = first.ts ? dayLabel(first.ts) : '';
            const before = turns[i - 1];
            const previous =
              before && (before.role === 'user' ? before.message : before.messages[before.messages.length - 1]);
            const newDay = !!label && (!previous?.ts || dayLabel(previous.ts) !== label);
            const results = turnArtifacts.get(turn.key);
            const panels = turnPanels.get(turn.key);
            const entryIds = (turn.role === 'user' ? [turn.message] : turn.messages).flatMap((message) =>
              message.id === undefined ? [] : [message.id],
            );
            const stableKey =
              turn.role === 'assistant' && before?.role === 'user' && before.message.id !== undefined
                ? `after-${before.message.id}`
                : (first.id ?? turn.key);
            return (
              <div
                key={`${sessionId}-${turn.role}-${stableKey}`}
                id={`agent-turn-${turn.key}`}
                data-entry-ids={entryIds.join(' ')}
                tabIndex={-1}
                className="agent-transcript-turn space-y-4"
              >
                {newDay && <DaySeparator label={label} />}
                {first.handoff ? (
                  <div className="space-y-1 text-base text-[var(--text-secondary)]">
                    <p className="break-words">{first.content}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      {first.handoff.status && (
                        <span className="text-sm">
                          {first.handoff.status === 'pending' ? 'En cola' : STATUS_LABELS[first.handoff.status]}
                        </span>
                      )}
                      {sessions.some((item) => item.id === first.handoff?.peer_session_id) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            if (first.handoff) selectSession(first.handoff.peer_session_id);
                          }}
                        >
                          Abrir conversación
                        </Button>
                      )}
                    </div>
                  </div>
                ) : turn.role === 'user' ? (
                  <MessageRow msg={turn.message} />
                ) : (
                  <AssistantTurn
                    messages={turn.messages}
                    startedAt={turn.startedAt}
                    agent={agentIdentity}
                    onUndo={messagesSessionId === sessionId ? undoEffect : undefined}
                    view={transcriptView}
                    hideReasoning
                    compact={compactTranscript}
                    panels={panels}
                    pendingQuestions={
                      turn.key === questionTurn ? { items: questions, onAnswered: reloadVisibleMessages } : undefined
                    }
                    sessionId={sessionId}
                    onPanelRespond={respondPanelStable}
                    onOpenModule={onOpenModule}
                    memoryOrigin={messagesSessionId === sessionId && !session?.incognito &&
                      activeProfile?.memory_scope !== 'none' ? memoryOrigin : undefined}
                    results={
                      results && (
                        <ArtifactList
                          artifacts={results}
                          sessionId={sessionId}
                          onRefresh={reloadVisibleMessages}
                          onOpenModule={onOpenModule}
                        />
                      )
                    }
                  />
                )}
                {messagesSessionId === sessionId && turn.role === 'assistant' && turn.messages.flatMap((message) =>
                  (message.tool_calls ?? []).map((call) => {
                    const proposal = readProfileProposal(call);
                    if (!proposal) return null;
                    const acceptedId = acceptedProposals[proposal.id];
                    return (
                      <AgentProfileProposalCard
                        key={proposal.id}
                        proposal={proposal}
                        acceptedId={acceptedId}
                        profile={profiles.find((profile) => profile.id === acceptedId)}
                        onReview={onReviewProfile}
                        onOpen={onOpenProfile}
                      />
                    );
                  }),
                )}
                {messagesSessionId === sessionId && turn.role === 'assistant' && (() => {
                  const requests = new Map(
                    turn.messages
                      .flatMap((message) => message.tool_calls ?? [])
                      .map(readConnectionRequest)
                      .filter((request) => request !== null)
                      .map((request) => [request.provider, request]),
                  );
                  return [...requests.values()].map((request) => (
                    <AgentConnectionRequestCard
                      key={`connection:${request.provider}`}
                      request={request}
                      onOpen={onOpenModule ? (provider) => onOpenModule('complementos', provider) : undefined}
                      onContinue={onContinue}
                    />
                  ));
                })()}
              </div>
            );
          })
        )}
        {compactTranscript && !earlier && attention?.kind === 'working' && (
          <div aria-hidden="true" className="flex items-center gap-2 text-base leading-relaxed text-[var(--text-secondary)]">
            <AgentAvatar
              seed={agentIdentity?.seed ?? 'antares-agent'}
              mascot={agentIdentity?.mascot}
              color={agentIdentity?.color}
              name={agentIdentity?.name}
              size={26}
              className="shrink-0"
              isBot={agentIdentity?.isBot}
              working
            />
            <ActivityLabel text={admitting ? 'Enviando tu mensaje' : attention.text} />
            {!admitting && <ElapsedTime since={liveSince} />}
          </div>
        )}
        {showChatPlan(transcript, recipients, showHero) && (
          <AgentHandoffs key={`handoffs:${sessionId}`} origin={sessionId} plan={plan} running={running && !messagesStale}
            evidenceAction={planEvidenceAction} profiles={recipients} sessions={sessions}
            files={context?.files} items={handoffs} refresh={() => void reloadVisibleMessages()} />
        )}
        {decisions}
        {pending.map((a) => (
          <div key={a.id} id={`agent-approval-${a.id}`}>
            <ApprovalCard
              approval={a}
              busy={!!deciding}
              decision={deciding?.id === a.id ? (deciding.approved ? 'approve' : 'deny') : undefined}
              onDecide={(id, ok, opts) => void decide(id, ok, opts)}
              onRule={(channel, rule) => void decideWithRule(a, channel, rule)}
            />
          </div>
        ))}
        {turnArtifacts.has(-1) && (
          <div id="agent-turn--1" tabIndex={-1}>
            <ArtifactList
              artifacts={turnArtifacts.get(-1) ?? []}
              sessionId={sessionId}
              onRefresh={reloadVisibleMessages}
              onOpenModule={onOpenModule}
            />
          </div>
        )}
        <AgentChatIdeas key={sessionId} sessionId={sessionId} settings={activeProfile?.proactive} show={!earlier} />
        {questionTurn === null &&
          questions.map((question) => (
            <div key={question.id}>
              <QuestionCard question={question} onAnswered={reloadVisibleMessages} />
            </div>
          ))}
      </div>

      {!earlier && showJump && (
        <div className="relative h-0 shrink-0">
          <button
            type="button"
            className="absolute bottom-2 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-secondary)] shadow-md transition-colors hover:text-[var(--text-primary)]"
            onClick={jumpToEnd}
          >
            <ArrowDown size={14} /> Ir al final
          </button>
        </div>
      )}
      <TranscriptCredentials
        session={session}
        earlier={!!earlier}
        context={context}
        messagesSessionId={messagesSessionId}
        open={credentialsOpen}
        onClose={() => setCredentialsOpen(false)}
        onRefresh={reloadVisibleMessages}
      />
      <div role="status" aria-label="Avisos del agente" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement && <span key={announcement.key}>{announcement.text}</span>}
      </div>
    </>
  );
}
