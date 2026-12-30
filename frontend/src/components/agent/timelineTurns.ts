import type { AgentArtifact, AgentMessage, AgentPanel, AgentToolCall } from '../../api/agentApi';
export type TimelineTurn =
  | { key: number; role: 'user'; message: AgentMessage }
  | { key: number; role: 'assistant'; messages: AgentMessage[]; startedAt?: number; closedAt?: number };

const STOP_NOTICE =
  '⏹ Turno detenido por el usuario. Una herramienta ya iniciada puede seguir ejecutándose; comprueba su resultado antes de repetirla.';

function closeBeforeCorrection(previous: TimelineTurn | undefined, timestamp: number) {
  if (previous?.role !== 'assistant') return;
  const last = previous.messages[previous.messages.length - 1];
  if (last.tool_calls?.length && !last.outcome && !last.tool_calls.some((call) => call.name === 'ask_user')) {
    previous.closedAt = timestamp;
  }
}

export function groupTurns(messages: AgentMessage[]): TimelineTurn[] {
  const turns: TimelineTurn[] = [];
  let startedAt: number | undefined;
  messages.forEach((message, index) => {
    if (message.role === 'tool_result') return;
    if (message.role === 'user') {
      closeBeforeCorrection(turns[turns.length - 1], message.ts);
      startedAt = message.ts;
      turns.push({ key: index, role: 'user', message });
      return;
    }
    if (message.notice && message.content.startsWith(STOP_NOTICE)) {
      const content = message.content.slice(STOP_NOTICE.length).trimStart();
      if (!content && !message.outcome) return;
      message = { ...message, content };
    }
    const last = turns[turns.length - 1];
    if (
      last?.role === 'assistant' &&
      !message.notice &&
      !last.messages[0].notice &&
      !last.messages[last.messages.length - 1].tool_calls?.some((call) => call.name === 'ask_user')
    )
      last.messages.push(message);
    else turns.push({ key: index, role: 'assistant', messages: [message], startedAt });
  });
  return turns;
}

function parseArtifactId(result?: string | null): string | null {
  if (!result) return null;
  try {
    const data: unknown = JSON.parse(result);
    if (
      data &&
      typeof data === 'object' &&
      'artifact' in data &&
      data.artifact &&
      typeof data.artifact === 'object' &&
      'id' in data.artifact &&
      typeof data.artifact.id === 'string'
    )
      return data.artifact.id;
  } catch {
    return null;
  }
  return null;
}

const artifactIds = new WeakMap<AgentToolCall, string | null>();

function resultArtifactId(call: AgentToolCall): string | null {
  let id = artifactIds.get(call);
  if (id === undefined) {
    id = parseArtifactId(call.result);
    artifactIds.set(call, id);
  }
  return id;
}

function appendToTurn<T>(placed: Map<number, T[]>, key: number, item: T) {
  const items = placed.get(key);
  if (items) items.push(item);
  else placed.set(key, [item]);
}

export function placeArtifacts(
  turns: TimelineTurn[],
  artifacts: AgentArtifact[],
  showUnlinked = true,
): Map<number, AgentArtifact[]> {
  const latest = new Map<string, AgentArtifact>();
  for (const artifact of artifacts) {
    if (artifact.files.length === 0) continue;
    const signature = artifact.files.map((file) => file.sha256).join(',');
    latest.delete(signature);
    latest.set(signature, artifact);
  }
  let fallback = -1;
  const owner = new Map<string, number>();
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue;
    fallback = turn.key;
    for (const call of turn.messages.flatMap((message) => message.tool_calls ?? [])) {
      const id = resultArtifactId(call);
      if (id) owner.set(id, turn.key);
    }
  }
  const placed = new Map<number, AgentArtifact[]>();
  for (const artifact of latest.values()) {
    if (!showUnlinked && !owner.has(artifact.id)) continue;
    const key = owner.get(artifact.id) ?? fallback;
    appendToTurn(placed, key, artifact);
  }
  return placed;
}

type AssistantTimelineTurn = Extract<TimelineTurn, { role: 'assistant' }>;

function callOwners(assistants: AssistantTimelineTurn[]): Map<string, AssistantTimelineTurn[]> {
  const owners = new Map<string, AssistantTimelineTurn[]>();
  for (const turn of assistants) {
    for (const call of turn.messages.flatMap((message) => message.tool_calls ?? [])) {
      const list = owners.get(call.id);
      if (!list) owners.set(call.id, [turn]);
      else if (list[list.length - 1] !== turn) list.push(turn);
    }
  }
  return owners;
}

function startedBy(candidates: AssistantTimelineTurn[], at: number): AssistantTimelineTurn | undefined {
  for (let i = candidates.length - 1; i >= 0; i--) {
    if ((candidates[i].messages[0].ts ?? 0) <= at) return candidates[i];
  }
  return undefined;
}

function panelTurn(
  candidates: AssistantTimelineTurn[] | undefined,
  fallback: AssistantTimelineTurn[],
  at: number,
): AssistantTimelineTurn | undefined {
  if (!candidates) return startedBy(fallback, at);
  if (candidates.length === 1) return candidates[0];
  return startedBy(candidates, at) ?? candidates[0];
}

export function placePanels(
  turns: TimelineTurn[],
  panels: AgentPanel[],
  showUnlinked = true,
): Map<number, AgentPanel[]> {
  const assistants = turns.filter((turn) => turn.role === 'assistant');
  const owners = callOwners(assistants);
  const placed = new Map<number, AgentPanel[]>();
  for (const panel of panels) {
    const turn = panelTurn(owners.get(panel.call_id), showUnlinked ? assistants : [], panel.created_at);
    if (!turn) continue;
    appendToTurn(placed, turn.key, panel);
  }
  return placed;
}
