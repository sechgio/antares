import type { AgentMemoryItem } from '../../api/agentApi';

export function memoryText(item: AgentMemoryItem): string {
  return (item.kind === 'procedure' ? item.when : item.content) ?? '';
}

export function memoryCorrection(item: AgentMemoryItem, text: string) {
  return item.kind === 'procedure' ? { when: text } : { content: text };
}
