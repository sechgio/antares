import type { AgentMessage } from '../../api/agentApi';

export type LiveMessages = { first: number; revision: number; message: AgentMessage };

export function accumulatePartial(
  request: { live?: LiveMessages; isCurrent: () => boolean } | undefined,
  revision: number,
  message: AgentMessage,
) {
  if (!request?.isCurrent()) return false;
  const previous = request.live;
  if (!previous || revision > previous.revision) {
    const first = previous && revision === previous.revision + 1 ? previous.first : revision;
    request.live = { first, revision, message };
  }
  return true;
}

export function transcriptChange(method: string, params: unknown, sessionId: string) {
  if (method !== 'agent.changed' || !params || typeof params !== 'object' ||
      !('session_id' in params) || params.session_id !== sessionId) return null;
  return {
    revision: 'revision' in params && typeof params.revision === 'number' ? params.revision : undefined,
    partial: 'partial' in params && isPartialMessage(params.partial) ? params.partial : undefined,
  };
}

export function replayLiveMessages(live: LiveMessages | undefined, revision: number | undefined) {
  if (!live || (revision !== undefined && live.revision <= revision)) return {};
  if (revision === undefined || live.first > revision + 1) return { refresh: true };
  return { replay: live };
}

export function replacePartial(messages: AgentMessage[], partial: AgentMessage) {
  return [...(messages[messages.length - 1]?.partial ? messages.slice(0, -1) : messages), partial];
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameJsonValue(item, right[index]))
    );
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(right, key) &&
          sameJsonValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
      )
    );
  }
  return false;
}

function sameMessage(left: AgentMessage, right: AgentMessage): boolean {
  return (
    left.id === right.id &&
    left.submission_id === right.submission_id &&
    left.role === right.role &&
    left.content === right.content &&
    left.reasoning === right.reasoning &&
    left.reasoning_ms === right.reasoning_ms &&
    left.tool_use_id === right.tool_use_id &&
    left.name === right.name &&
    left.ts === right.ts &&
    sameMessageStatus(left, right) &&
    sameMessageDetails(left, right)
  );
}

function sameMessageStatus(left: AgentMessage, right: AgentMessage) {
  return left.partial === right.partial && left.received === right.received && left.notice === right.notice &&
    left.outcome === right.outcome && left.summary === right.summary;
}

function sameMessageDetails(left: AgentMessage, right: AgentMessage) {
  return sameJsonValue(left.attachments, right.attachments) &&
    sameJsonValue(left.tool_calls, right.tool_calls) &&
    sameJsonValue(left.handoff, right.handoff);
}

export function reuseMessages(previous: AgentMessage[], next: AgentMessage[]): AgentMessage[] {
  let reused = 0;
  const messages = next.map((message, index) => {
    const current = previous[index];
    if (current && sameMessage(current, message)) {
      reused += 1;
      return current;
    }
    return message;
  });
  return reused === next.length && previous.length === next.length ? previous : messages;
}

export function isPartialMessage(value: unknown): value is AgentMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'role' in value &&
    value.role === 'assistant' &&
    'partial' in value &&
    value.partial === true &&
    'content' in value &&
    typeof value.content === 'string' &&
    'ts' in value &&
    typeof value.ts === 'number' &&
    (!('reasoning' in value) || typeof value.reasoning === 'string') &&
    (!('reasoning_ms' in value) || typeof value.reasoning_ms === 'number')
  );
}
