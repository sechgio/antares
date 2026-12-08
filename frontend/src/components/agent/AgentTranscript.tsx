import { memo, startTransition, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { ArrowDown } from 'lucide-react';
import {
  agentApi,
  type AgentChannel,
  type AgentContext,
  type AgentProfile,
  type AgentPanel,
  type AgentPanelResponse,
  type AgentApproval,
  type AgentArtifact,
  type AgentQuestion,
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
import {
  ApprovalCard,
  AssistantTurn,
  DaySeparator,
  MessageRow,
  dayLabel,
  sameItems,
  type TimelineTurn,
  type TranscriptView,
} from './AgentTimeline';
import { PlanCard } from './AgentPlanCard';
import AgentHandoffs from './AgentHandoffs';
import ActivityLabel from './ActivityLabel';
import { AgentProfileProposalCard, readProfileProposal, type AgentProfileProposal } from './AgentProfileProposalCard';
import { AgentConnectionRequestCard, readConnectionRequest } from './AgentConnectionRequestCard';
import { AgentChatIdeas } from './AgentProactive';
import AgentOnboarding, { AgentWelcome } from './AgentOnboarding';
import { profileNeedsOnboarding } from './onboardingCatalog';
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
    <div className="custom-scrollbar mx-auto mb-[calc(var(--agent-dock-h,0px)+0.5rem)] max-h-[45%] w-full max-w-[800px] shrink-0 overflow-y-auto px-4 empty:hidden">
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

// Al abrir otra conversación o cargar historial, los turnos ya existentes aparecen asentados:
// solo lo que llega después anima su entrada.
function finishEntrances(list: HTMLElement | null) {
  if (typeof list?.getAnimations !== 'function') return;
  for (const animation of list.getAnimations({ subtree: true })) {
    const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
    if (target === list || target?.closest('.agent-transcript-loading')) continue;
    if (animation.effect?.getComputedTiming().iterations !== Infinity) animation.finish();
  }
}

type TurnActions = {
  selectSession: (id: string) => void;
  onReviewProfile: (proposal: AgentProfileProposal) => void;
  onOpenProfile: (profile: AgentProfile) => Promise<void>;
  onContinue?: (text: string) => void;
  memoryOrigin: (sourceSession: string, message: number) => void;
};

type TranscriptTurnProps = {
  turn: TimelineTurn;
  day: string | null;
  peerOpen: boolean;
  current: boolean;
  sessionId: string;
  agentIdentity: ComponentProps<typeof AssistantTurn>['agent'];
  undoEffect: (callId: string) => Promise<void>;
  transcriptView: TranscriptView;
  compactTranscript: boolean;
  panels: AgentPanel[] | undefined;
  questions: AgentQuestion[] | undefined;
  results: AgentArtifact[] | undefined;
  reloadVisibleMessages: () => void;
  respondPanelStable: (panel: AgentPanel, response: AgentPanelResponse) => Promise<void>;
  onOpenModule: ((module: string, id?: string) => void) | undefined;
  profiles: AgentProfile[];
  acceptedProposals: Record<string, string>;
  canContinue: boolean;
  memoryLinks: boolean;
  actions: RefObject<TurnActions>;
};

function TranscriptTurnView({
  turn, day, peerOpen, current, sessionId, agentIdentity, undoEffect, transcriptView, compactTranscript, panels,
  questions, results, reloadVisibleMessages, respondPanelStable, onOpenModule, profiles, acceptedProposals,
  canContinue, memoryLinks, actions,
}: TranscriptTurnProps) {
  const first = turn.role === 'user' ? turn.message : turn.messages[0];
  const entryIds = (turn.role === 'user' ? [turn.message] : turn.messages).flatMap((message) =>
    message.id === undefined ? [] : [message.id],
  );
  return (
    <div
      id={`agent-turn-${turn.key}`}
      data-entry-ids={entryIds.join(' ')}
      tabIndex={-1}
      className="agent-transcript-turn space-y-4"
    >
      {day && <DaySeparator label={day} />}
      {first.handoff ? (
        <div className="space-y-1 text-base text-[var(--text-secondary)]">
          <p className="break-words">{first.content}</p>
          <div className="flex flex-wrap items-center gap-2">
            {first.handoff.status && (
              <span className="text-sm">
                {first.handoff.status === 'pending' ? 'En cola' : STATUS_LABELS[first.handoff.status]}
              </span>
            )}
            {peerOpen && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (first.handoff) actions.current.selectSession(first.handoff.peer_session_id);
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
          onUndo={current ? undoEffect : undefined}
          view={transcriptView}
          hideReasoning
          compact={compactTranscript}
          panels={panels}
          pendingQuestions={questions && { items: questions, onAnswered: reloadVisibleMessages }}
          sessionId={sessionId}
          onPanelRespond={respondPanelStable}
          onOpenModule={onOpenModule}
          memoryOrigin={current && memoryLinks ? (source, message) => actions.current.memoryOrigin(source, message) : undefined}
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
      {current && turn.role === 'assistant' && turn.messages.flatMap((message) =>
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
              onReview={(item) => actions.current.onReviewProfile(item)}
              onOpen={(profile) => actions.current.onOpenProfile(profile)}
            />
          );
        }),
      )}
      {current && turn.role === 'assistant' && (() => {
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
            onContinue={canContinue ? (text) => actions.current.onContinue?.(text) : undefined}
          />
        ));
      })()}
    </div>
  );
}

function sameTurn(left: TimelineTurn, right: TimelineTurn): boolean {
  if (left.key !== right.key) return false;
  if (left.role === 'user') return right.role === 'user' && left.message === right.message;
  return right.role === 'assistant' && left.startedAt === right.startedAt && sameItems(left.messages, right.messages);
}

const LIST_PROPS = new Set<keyof TranscriptTurnProps>(['turn', 'panels', 'questions', 'results']);

const TranscriptTurn = memo(TranscriptTurnView, (prev, next) =>
  (Object.keys(next) as (keyof TranscriptTurnProps)[]).every((key) => LIST_PROPS.has(key) || prev[key] === next[key])
  && sameTurn(prev.turn, next.turn)
  && sameItems(prev.panels, next.panels)
  && sameItems(prev.questions, next.questions)
  && sameItems(prev.results, next.results));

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
  onOnboarded,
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
  onOnboarded?: (profile: AgentProfile) => void;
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
  const recipients = assignableProfiles(session, profiles);
  const actions = useRef<TurnActions>({ selectSession, onReviewProfile, onOpenProfile, onContinue, memoryOrigin });
  useLayoutEffect(() => {
    actions.current = { selectSession, onReviewProfile, onOpenProfile, onContinue, memoryOrigin };
  });
  const loaded = messagesSessionId === sessionId;
  const [welcomed, setWelcomed] = useState('');
  const firstTurn = turns[firstShown];
  const firstEntry = firstTurn && (firstTurn.role === 'user' ? firstTurn.message.id : firstTurn.messages[0].id);
  useLayoutEffect(() => {
    finishEntrances(listRef.current);
  }, [sessionId, loaded, earlier, firstEntry, listRef]);
  // La conversación nueva entra con un fundido corto en vez de sustituir a la anterior de golpe.
  // WAAPI con opacity/transform: corre en el compositor aunque el hilo principal siga montando turnos.
  const fadedSession = useRef(sessionId);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!showsContent || fadedSession.current === sessionId || typeof list?.animate !== 'function') return;
    fadedSession.current = sessionId;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    list.animate(
      [
        { opacity: 0, transform: 'translateY(6px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
    );
  }, [showsContent, sessionId, listRef]);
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
        className="custom-scrollbar min-h-0 flex-1 space-y-5 overflow-y-auto [scrollbar-gutter:stable_both-edges] px-4 pb-[calc(var(--agent-dock-h,0px)+0.75rem)] pt-3 [&>*]:mx-auto [&>*]:max-w-[880px]"
      >
        {firstShown === 0 && (earlier ? earlier.before : before) !== null && (
          <div className="flex justify-center">
            <Button size="sm" variant="ghost" disabled={historyBusy} onClick={() => void visitHistory()} pending={historyBusy} pendingLabel="Cargando…">
              Cargar mensajes anteriores
            </Button>
          </div>
        )}
        {!showsContent ? (
          <p role="status" className="agent-transcript-loading py-8 text-center text-base text-[var(--text-secondary)]">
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
            {readyProviders.length > 0 && onOnboarded && profileNeedsOnboarding(activeProfile) ? (
              <AgentOnboarding
                profile={activeProfile}
                onOpenConnection={onOpenModule ? (provider) => onOpenModule('complementos', provider) : undefined}
                onDone={(saved) => {
                  setWelcomed(saved.id);
                  onOnboarded(saved);
                }}
              />
            ) : activeProfile && welcomed === activeProfile.id ? (
              <AgentWelcome profile={activeProfile} />
            ) : (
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
            )}
            {readyProviders.length === 0 && onConfigureProvider && (
              <Button size="sm" onClick={onConfigureProvider}>
                Configurar IA
              </Button>
            )}
          </div>
        ) : (
          turns.slice(firstShown).map((turn, shown) => {
            const i = firstShown + shown;
            const first = turn.role === 'user' ? turn.message : turn.messages[0];
            const label = first.ts ? dayLabel(first.ts) : '';
            const before = turns[i - 1];
            const previous =
              before && (before.role === 'user' ? before.message : before.messages[before.messages.length - 1]);
            const newDay = !!label && (!previous?.ts || dayLabel(previous.ts) !== label);
            const stableKey =
              turn.role === 'assistant' && before?.role === 'user' && before.message.id !== undefined
                ? `after-${before.message.id}`
                : (first.id ?? turn.key);
            return (
              <TranscriptTurn
                key={`${sessionId}-${turn.role}-${stableKey}`}
                turn={turn}
                day={newDay ? label : null}
                peerOpen={!!first.handoff && sessions.some((item) => item.id === first.handoff?.peer_session_id)}
                current={messagesSessionId === sessionId}
                sessionId={sessionId}
                agentIdentity={agentIdentity}
                undoEffect={undoEffect}
                transcriptView={transcriptView}
                compactTranscript={compactTranscript}
                panels={turnPanels.get(turn.key)}
                questions={turn.key === questionTurn ? questions : undefined}
                results={turnArtifacts.get(turn.key)}
                reloadVisibleMessages={reloadVisibleMessages}
                respondPanelStable={respondPanelStable}
                onOpenModule={onOpenModule}
                profiles={profiles}
                acceptedProposals={acceptedProposals}
                canContinue={!!onContinue}
                memoryLinks={!session?.incognito && activeProfile?.memory_scope !== 'none'}
                actions={actions}
              />
            );
          })
        )}
        {compactTranscript && !earlier && attention?.kind === 'working' && (
          <div aria-hidden="true" className="agent-working-row flex min-w-0 items-center gap-2.5 text-sm">
            <AgentAvatar
              seed={agentIdentity?.seed ?? 'antares-agent'}
              mascot={agentIdentity?.mascot}
              color={agentIdentity?.color}
              name={agentIdentity?.name}
              size={20}
              className="shrink-0"
              isBot={agentIdentity?.isBot}
              working
            />
            <ActivityLabel text={admitting ? 'Enviando tu mensaje' : attention.text} />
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
            aria-label="Ir al final"
            title="Ir al final"
            className="absolute bottom-[calc(var(--agent-dock-h,0px)+0.5rem)] left-1/2 z-20 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--border-medium)] bg-[var(--agent-panel)] text-[var(--text-secondary)] shadow-md transition-colors hover:text-[var(--text-primary)]"
            onClick={jumpToEnd}
          >
            <ArrowDown size={16} aria-hidden="true" />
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
