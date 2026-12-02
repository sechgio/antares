import type { AgentMessage, AgentPlan } from '../../api/agentApi';

export function visiblePlan(plan: AgentPlan | null, messages: AgentMessage[]): AgentPlan | null {
  if (!plan?.steps.every((step) => step.status === 'done')) return plan;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.tool_calls?.some((call) => call.name === 'task_plan' && call.status === 'done')) return plan;
    if (message.role === 'user') return null;
  }
  return plan;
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
    left.role === right.role &&
    left.content === right.content &&
    left.reasoning === right.reasoning &&
    left.reasoning_ms === right.reasoning_ms &&
    left.tool_use_id === right.tool_use_id &&
    left.name === right.name &&
    left.ts === right.ts &&
    left.partial === right.partial &&
    left.notice === right.notice &&
    sameJsonValue(left.attachments, right.attachments) &&
    sameJsonValue(left.tool_calls, right.tool_calls) &&
    sameJsonValue(left.handoff, right.handoff)
  );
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
