import { OpenUiEditHistory, editHistoryFor } from './openUiEditHistory';
import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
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
import PanelRenderer from './PanelRenderer';
import AgentApprovalPrompt from './AgentApprovalPrompt';
import DirectFileApprovalCard, { supportsDirectFileApproval } from './DirectFileApprovalCard';
import {
  AssistantTurn,
  dayLabel,
  type TimelineTurn,
} from './AgentTimeline';
import AgentHandoffs from './AgentHandoffs';
import ActivityLabel from './ActivityLabel';
import type { AgentProfileProposal } from './AgentProfileProposalCard';
import { AgentChatIdeas } from './AgentProactive';
import AgentOnboarding, { AgentWelcome } from './AgentOnboarding';
import { profileNeedsOnboarding } from './onboardingCatalog';
import { TranscriptTurn, type TurnActions } from './TranscriptTurn';
import { useUnreadDivider } from './unreadDivider';
import type { useAgentTranscript } from './useAgentTranscript';

const FIRST_PAINT_TURNS = 4;
const TRANSCRIPT_PAUSE_MS = 30 * 60 * 1000;
const TRANSCRIPT_CLOCK = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function transcriptTimeLabel(ts: number, previous?: number): string | null {
  if (!ts) return null;
  const date = new Date(ts);
  const newDay = !previous || date.toDateString() !== new Date(previous).toDateString();
  if (newDay) return `${dayLabel(ts)} · ${TRANSCRIPT_CLOCK.format(date)}`;
  return ts - previous >= TRANSCRIPT_PAUSE_MS ? TRANSCRIPT_CLOCK.format(date) : null;
}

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

const PREFETCH_OLDER_PX = 4000;

function useAutoLoadOlder(transcript: ReturnType<typeof useAgentTranscript>, firstShown: number) {
  const { earlier, before, historyBusy, listRef, turns, visitHistory } = transcript;
  const cursor = earlier ? earlier.before : before;
  const failedCursor = useRef<number | null>(null);
  const latest = useRef({ cursor, historyBusy, firstShown, visitHistory });
  useLayoutEffect(() => {
    latest.current = { cursor, historyBusy, firstShown, visitHistory };
  });
  const maybeLoadOlder = useCallback(() => {
    const { cursor, historyBusy, firstShown, visitHistory } = latest.current;
    const list = listRef.current;
    if (!list || cursor === null || historyBusy || firstShown > 0 || cursor === failedCursor.current) return;
    if (list.scrollTop > PREFETCH_OLDER_PX) return;
    void visitHistory().then((ok) => {
      if (!ok) failedCursor.current = cursor;
    });
  }, [listRef]);
  useEffect(maybeLoadOlder, [maybeLoadOlder, cursor, historyBusy, firstShown, turns.length]);
  return maybeLoadOlder;
}

function UnreadDivider() {
  return (
    <div data-unread-divider role="separator" aria-label="Nuevos mensajes"
      className="flex items-center gap-3 text-xs font-medium text-[var(--accent-primary)]">
      <span aria-hidden="true" className="h-px flex-1 bg-current opacity-40" />
      Nuevos mensajes
      <span aria-hidden="true" className="h-px flex-1 bg-current opacity-40" />
    </div>
  );
}

function showHandoffs({ changingSession, handoffs }: ReturnType<typeof useAgentTranscript>, showHero: boolean) {
  if (showHero || changingSession) return false;
  return handoffs.length > 0;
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

function finishEntrances(list: HTMLElement | null) {
  if (typeof list?.getAnimations !== 'function') return;
  for (const animation of list.getAnimations({ subtree: true })) {
    const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
    if (target === list || target?.closest('.agent-transcript-loading')) continue;
    if (animation.effect?.getComputedTiming().iterations !== Infinity) animation.finish();
  }
}

function onboardingFor(providerCount: number, onDone: ((profile: AgentProfile) => void) | undefined, profile: AgentProfile | null) {
  return providerCount > 0 && onDone && profileNeedsOnboarding(profile) ? { profile, onDone } : null;
}

function transcriptReady(loading: boolean, changing: boolean, messageCount: number) {
  return !loading || (!changing && messageCount > 0);
}

function firstEntryId(turn?: TimelineTurn) {
  if (!turn) return undefined;
  return turn.role === 'user' ? turn.message.id : turn.messages[0].id;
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
  deciding,
  decide,
  decideWithRule,
  refreshAfterFileApproval,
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
  deciding: { id: string; approved: boolean } | null;
  decide: (id: string, ok: boolean, opts?: Parameters<typeof agentApi.agentApprove>[1]) => Promise<void>;
  decideWithRule: (approval: AgentApproval, channel: AgentChannel, rule: 'allow' | 'deny') => Promise<void>;
  refreshAfterFileApproval?: () => void;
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
    loadingMessages,
    changingSession,
    messages,
    turns,
    turnArtifacts,
    turnPanels,
    unplacedPanelReplies,
    messagesSessionId,
    transcriptView,
    compactTranscript,
    questionTurn,
    questions,
    reloadVisibleMessages,
    attention,
    handoffs,
    pending,
    context,
    showJump,
    announcement,
  } = transcript;
  const directApproval = refreshAfterFileApproval ? pending.find(supportsDirectFileApproval) : undefined;
  const showsContent = transcriptReady(loadingMessages, changingSession, messages.length);
  const firstShown = useFirstShownTurn(sessionId, transcript, showsContent);
  const maybeLoadOlder = useAutoLoadOlder(transcript, firstShown);
  const { dividerTurn, progressFailed } = useUnreadDivider(sessionId, transcript, firstShown);

  const actions = useRef<TurnActions>({ selectSession, onReviewProfile, onOpenProfile, onContinue });
  useLayoutEffect(() => {
    actions.current = { selectSession, onReviewProfile, onOpenProfile, onContinue };
  });
  const loaded = messagesSessionId === sessionId;
  const [welcomed, setWelcomed] = useState('');
  const onboarding = onboardingFor(readyProviders.length, onOnboarded, activeProfile);
  const firstEntry = firstEntryId(turns[firstShown]);
  useLayoutEffect(() => {
    finishEntrances(listRef.current);
  }, [sessionId, loaded, earlier, firstEntry, listRef]);
  // @external(WAAPI) Las animaciones de opacity y transform pueden continuar en el compositor mientras el hilo principal está ocupado.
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
    <OpenUiEditHistory.Provider value={editHistoryFor(loaded, earlier?.messages, messages)}>
      {progressFailed && <p role="alert">No se pudo actualizar la última lectura de este chat.</p>}
      {session && earlier && (
        <div className="agent-return-latest mx-auto flex w-full justify-end">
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
        onScroll={() => {
          onListScroll();
          maybeLoadOlder();
        }}
        role="region"
        aria-label="Mensajes"
        tabIndex={-1}
        className="agent-reading-column custom-scrollbar min-h-0 flex-1 space-y-5 overflow-y-auto [scrollbar-gutter:stable_both-edges] pb-[calc(var(--agent-dock-h,0px)+1rem)] pt-4"
      >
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
            {onboarding ? (
              <AgentOnboarding
                profile={onboarding.profile}
                onOpenConnection={onOpenModule ? (provider) => onOpenModule('complementos', provider) : undefined}
                onDone={(saved) => {
                  setWelcomed(saved.id);
                  onboarding.onDone(saved);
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
          turns.slice(firstShown).flatMap((turn, shown) => {
            const i = firstShown + shown;
            const first = turn.role === 'user' ? turn.message : turn.messages[0];
            const before = turns[i - 1];
            const previous =
              before && (before.role === 'user' ? before.message : before.messages[before.messages.length - 1]);
            const stableKey =
              turn.role === 'assistant' && before?.role === 'user' && before.message.id !== undefined
                ? `after-${before.message.id}`
                : (first.id ?? turn.key);
            const row = (
              <TranscriptTurn
                key={`${sessionId}-${turn.role}-${stableKey}`}
                turn={turn}
                timeLabel={transcriptTimeLabel(first.ts, previous?.ts)}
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
                actions={actions}
              />
            );
            return i === dividerTurn ? [<UnreadDivider key="unread-divider" />, row] : [row];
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
        {showHandoffs(transcript, showHero) && (
          <AgentHandoffs key={`handoffs:${sessionId}`} origin={sessionId} items={handoffs}
            refresh={() => void reloadVisibleMessages()} />
        )}
        {decisions}
        {unplacedPanelReplies.map((panel) => (
          <PanelRenderer key={panel.id} panel={panel} sessionId={sessionId} onRespond={respondPanelStable} />
        ))}
        {pending.map((a) => {
          const waitingForFile = directApproval && a !== directApproval && supportsDirectFileApproval(a);
          const prompt = (
            <AgentApprovalPrompt
              approval={a}
              busy={!!deciding || !!waitingForFile}
              decision={deciding?.id === a.id ? (deciding.approved ? 'approve' : 'deny') : undefined}
              onDecide={(id, ok, opts) => void decide(id, ok, opts)}
              onRule={(channel, rule) => void decideWithRule(a, channel, rule)}
            />
          );
          return (
            <div key={a.id} id={`agent-approval-${a.id}`}>
              {a === directApproval && refreshAfterFileApproval
                ? <DirectFileApprovalCard key={a.id} approval={a} onDecision={refreshAfterFileApproval} fallback={prompt} />
                : prompt}
            </div>
          );
        })}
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
    </OpenUiEditHistory.Provider>
  );
}
