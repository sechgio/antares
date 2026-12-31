import { type ComponentProps } from 'react';
import type { AgentArtifact, AgentMessage } from '../../api/agentApi';
import { ToastProvider } from '../../hooks/useToast';
import { AgentTranscript } from './AgentTranscript';
import { groupTurns, placeArtifacts, placePanels } from './AgentTimeline';
import { useConversationAttention } from './useConversationAttention';

type TranscriptState = ComponentProps<typeof AgentTranscript>['transcript'];

const noop = () => {};
const asyncNoop = async () => {};
const identity = { seed: 'antares-agent', name: 'Agente' };
const profiles: ComponentProps<typeof AgentTranscript>['profiles'] = [];
const accepted = {};
const listRef = { current: null };
const artifacts: AgentArtifact[] = [
  {
    id: 'informe',
    family: 'informe',
    template_id: 'tpl',
    template_revision: '1',
    files: [{ name: 'informe.pdf', sha256: '0'.repeat(64), pages: 1, mime: 'application/pdf', size: 10 }],
  },
];

function transcriptFor(messages: AgentMessage[], transcriptView: TranscriptState['transcriptView']): TranscriptState {
  const turns = groupTurns(messages);
  return {
    earlier: null,
    before: null,
    historySearchOpen: false,
    artifactShelfOpen: false,
    credentialsOpen: false,
    historyBusy: false,
    loadingMessages: false,
    changingSession: false,
    messages,
    turns,
    artifacts,
    turnArtifacts: placeArtifacts(turns, artifacts),
    turnPanels: placePanels(turns, []),
    unplacedPanelReplies: [],
    messagesSessionId: 's1',
    transcriptView,
    compactTranscript: transcriptView === 'normal',
    questionTurn: null,
    questions: [],
    reloadVisibleMessages: noop,
    attention: null,
    handoffs: [],
    historyTarget: null,
    running: true,
    messagesStale: false,
    pending: [],
    context: null,
    showJump: false,
    announcement: null,
    listRef,
    onListScroll: noop,
    jumpToEnd: noop,
  } as unknown as TranscriptState;
}

export function Transcript({
  messages,
  sessionId = 's1',
  working = false,
  preferences,
  view = 'normal',
}: {
  messages: AgentMessage[];
  sessionId?: string;
  working?: boolean;
  preferences?: Pick<ComponentProps<typeof AgentTranscript>, 'session' | 'profiles' | 'onPreferenceSaved'>;
  view?: TranscriptState['transcriptView'];
}) {
  const { attention, announcement } = useConversationAttention({
    sessionId,
    messages,
    running: working,
    changingSession: false,
    messagesStale: false,
    pending: [],
    questions: [],
    compactTranscript: view === 'normal',
    openPanel: undefined,
  });
  return (
    <ToastProvider>
      <AgentTranscript
        transcript={{ ...transcriptFor(messages, view), messagesSessionId: sessionId, attention, announcement }}
        admitting={false}
        session={preferences?.session ?? null}
        onPreferenceSaved={preferences?.onPreferenceSaved}
        sessionId={sessionId}
        showHero={false}
        agentIdentity={identity}
        readyProviders={[]}
        onConfigureProvider={undefined}
        sessions={[]}
        selectSession={noop}
        undoEffect={asyncNoop}
        respondPanelStable={asyncNoop}
        deciding={null}
        decide={asyncNoop}
        decideWithRule={asyncNoop}
        activeProfile={null}
        onOpenModule={noop}
        profiles={preferences?.profiles ?? profiles}
        acceptedProposals={accepted}
        onReviewProfile={noop}
        onOpenProfile={asyncNoop}
        decisions={null}
      />
    </ToastProvider>
  );
}
