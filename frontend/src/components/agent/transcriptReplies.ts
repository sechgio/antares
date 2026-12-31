import type { AgentPanel, AgentQuestion } from '../../api/agentApi';
import type { placePanels, TimelineTurn } from './AgentTimeline';

function pendingPanelReplies(panels: AgentPanel[], placed: ReturnType<typeof placePanels>, viewingHistory: boolean) {
  const pending = panels.filter((panel) => panel.delivery_pending);
  const unplaced = viewingHistory
    ? []
    : pending.filter((panel) => !Array.from(placed.values()).some((items) => items.includes(panel)));
  return { pendingPanel: pending[0], unplacedPanelReplies: unplaced };
}

function requiresUserInput(
  questions: AgentQuestion[],
  openPanel: AgentPanel | undefined,
  pendingPanel: AgentPanel | undefined,
) {
  return questions.length > 0 || openPanel !== undefined || pendingPanel !== undefined;
}

export function transcriptReplies(
  turns: TimelineTurn[],
  turnPanels: ReturnType<typeof placePanels>,
  questions: AgentQuestion[],
  panels: AgentPanel[],
  viewingHistory: boolean,
) {
  const [lastTurn] = turns.filter((turn) => turn.role !== 'user' || !turn.message.received).slice(-1);
  const questionTurn =
    questions.length &&
    lastTurn?.role === 'assistant' &&
    lastTurn.messages.some((message) =>
      message.tool_calls?.some((call) => call.name === 'ask_user' && ['running', 'queued'].includes(call.status)),
    )
      ? lastTurn.key
      : null;
  const openPanel =
    lastTurn?.role === 'assistant'
      ? turnPanels
          .get(lastTurn.key)
          ?.find((panel) => panel.status === 'open' && (panel.type === 'choice' || panel.type === 'form'))
      : undefined;
  const { pendingPanel, unplacedPanelReplies } = pendingPanelReplies(panels, turnPanels, viewingHistory);
  const awaitingResponse = requiresUserInput(questions, openPanel, pendingPanel);
  return { questionTurn, openPanel: pendingPanel ?? openPanel, unplacedPanelReplies, awaitingResponse };
}
