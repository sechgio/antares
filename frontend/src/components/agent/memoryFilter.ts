import type { AgentMemoryItem, AgentProfile } from '../../api/agentApi';
import { memoryText } from './memoryCorrection';

export const searchKey = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');

export function matchesMemory(
  item: AgentMemoryItem,
  query: string,
  filter: string,
  profiles: AgentProfile[],
  sections?: Record<string, string>,
) {
  if (!matchesKind(item, filter)) return false;
  if (!query) return true;
  const fields = [item.title, memoryText(item), profiles.find((p) => p.id === item.profile_id)?.name];
  for (const recipient of profiles) {
    if (item.shared_with_profiles?.includes(recipient.id)) fields.push(recipient.name, sections?.[recipient.id]);
  }
  if (item.kind === 'workstream') fields.push(item.next_step, item.needs);
  if (item.kind === 'entity') fields.push(...item.aliases);
  if (item.kind === 'journal') fields.push(item.date);
  if (item.kind === 'procedure') fields.push(...(item.steps ?? []).map((step) => step.purpose));
  return fields.some((field) => field && searchKey(field).includes(query));
}

function matchesKind(item: AgentMemoryItem, filter: string) {
  if (filter === 'shared') return Boolean(item.shared_with_profiles?.length);
  return !filter || item.kind === filter;
}
