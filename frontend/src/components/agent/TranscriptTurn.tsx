import { memo, type ComponentProps, type RefObject } from 'react';
import type { AgentArtifact, AgentPanel, AgentPanelResponse, AgentProfile, AgentQuestion } from '../../api/agentApi';
import TaskResultCard from './TaskResultCard';
import { MemoryFeedback } from './MemoryFeedback';
import { ArtifactList } from './ArtifactCard';
import Button from '../ui/Button';
import { STATUS_LABELS } from './ScheduledTaskHistory';
import {
  AssistantTurn,
  MessageRow,
  sameItems,
  TranscriptTimeSeparator,
  type TimelineTurn,
  type TranscriptView,
} from './AgentTimeline';
import { AgentProfileProposalCard, readProfileProposal, type AgentProfileProposal } from './AgentProfileProposalCard';
import { AgentConnectionRequestCard, readConnectionRequest } from './AgentConnectionRequestCard';

export type TurnActions = {
  selectSession: (id: string) => void;
  onReviewProfile: (proposal: AgentProfileProposal) => void;
  onOpenProfile: (profile: AgentProfile) => Promise<void>;
  onContinue?: (text: string) => void;
};

type TranscriptTurnProps = {
  privateChat: boolean;
  turn: TimelineTurn;
  timeLabel: string | null;
  peerOpen: boolean;
  current: boolean;
  active?: boolean;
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
  actions: RefObject<TurnActions>;
};

function TranscriptTurnView({
  privateChat,
  turn,
  timeLabel,
  peerOpen,
  current,
  active,
  sessionId,
  agentIdentity,
  undoEffect,
  transcriptView,
  compactTranscript,
  panels,
  questions,
  results,
  reloadVisibleMessages,
  respondPanelStable,
  onOpenModule,
  profiles,
  acceptedProposals,
  canContinue,
  actions,
}: TranscriptTurnProps) {
  const first = turn.role === 'user' ? turn.message : turn.messages[0];
  const entryIds = (turn.role === 'user' ? [turn.message] : turn.messages).flatMap((message) =>
    message.id === undefined ? [] : [message.id],
  );
  return (
    <div
      id={`agent-turn-${turn.key}`}
      data-entry-ids={entryIds.join(' ')}
      data-message-role={first.handoff ? undefined : turn.role}
      tabIndex={-1}
      className="agent-transcript-turn space-y-4"
    >
      {timeLabel && <TranscriptTimeSeparator label={timeLabel} ts={first.ts} />}
      {first.compaction ? (
        <p className="text-center text-xs tabular-nums text-[var(--text-secondary)]">{first.content}</p>
      ) : first.handoff ? (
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
        <>
          <MessageRow msg={turn.message} />
          <MemoryFeedback messageId={turn.message.id} />
        </>
      ) : (
        <AssistantTurn
          messages={turn.messages}
          active={active}
          startedAt={turn.startedAt}
          closedAt={turn.closedAt}
          artifactIds={results?.map(artifact => artifact.id)}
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
      {turn.role === 'assistant' && turn.messages.map((message) => message.outcome && (
        <TaskResultCard key={message.id ?? message.ts} message={message} messages={turn.messages} artifacts={results} privateChat={privateChat} />
      ))}
      {current &&
        turn.role === 'assistant' &&
        turn.messages.flatMap((message) =>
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
      {current &&
        turn.role === 'assistant' &&
        (() => {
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
  return right.role === 'assistant' && left.startedAt === right.startedAt &&
    left.closedAt === right.closedAt && sameItems(left.messages, right.messages);
}

const LIST_PROPS = new Set<keyof TranscriptTurnProps>(['turn', 'panels', 'questions', 'results']);

export const TranscriptTurn = memo(
  TranscriptTurnView,
  (prev, next) =>
    (Object.keys(next) as (keyof TranscriptTurnProps)[]).every(
      (key) => LIST_PROPS.has(key) || prev[key] === next[key],
    ) &&
    sameTurn(prev.turn, next.turn) &&
    sameItems(prev.panels, next.panels) &&
    sameItems(prev.questions, next.questions) &&
    sameItems(prev.results, next.results),
);
