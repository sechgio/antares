import type { AgentSession } from '../../api/agentApi';
import type { AgentReviewSource } from '../espacios/utils/agentReviewSource';
import { isReviewableAgentSource } from './agentReviewDraft';

export function restoreAgentReviewSource({
  source,
  sessions,
  saved,
  onOpen,
  onUnavailable,
  onRestore,
}: {
  source?: AgentReviewSource;
  sessions: AgentSession[] | null;
  saved: string | null;
  onOpen: (source: AgentReviewSource) => void;
  onUnavailable: () => void;
  onRestore: (id: string) => void;
}): void {
  if (source) {
    const session = sessions?.find((item) => item.id === source.sessionId);
    if (isReviewableAgentSource(session)) onOpen(source);
    else onUnavailable();
    return;
  }
  if (saved && sessions?.some((session) => session.id === saved)) onRestore(saved);
}
