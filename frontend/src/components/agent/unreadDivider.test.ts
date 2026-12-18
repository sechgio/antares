import { beforeEach, expect, it } from 'vitest';
import type { AgentMessage } from '../../api/agentApi';
import { groupTurns } from './AgentTimeline';
import { firstUnreadMessage, lastSeenMessage, markMessagesSeen, newestMessageId, turnHolding } from './unreadDivider';

const conversation: AgentMessage[] = [
  { id: 1, role: 'user', content: 'Prepara el informe', ts: 1 },
  { id: 2, role: 'assistant', content: 'Empiezo', ts: 2 },
  { id: 3, role: 'user', content: '¿Cómo va?', ts: 3 },
  { id: 4, role: 'assistant', content: 'Terminado', ts: 4 },
];

beforeEach(() => localStorage.clear());

it('recuerda solo avances: nunca retrocede lo último visto', () => {
  expect(lastSeenMessage('s1')).toBeUndefined();
  markMessagesSeen('s1', 4);
  markMessagesSeen('s1', 2);
  expect(lastSeenMessage('s1')).toBe(4);
});

it('sin visita previa no hay separador y el primer turno nuevo es del agente', () => {
  const turns = groupTurns(conversation);
  expect(firstUnreadMessage(turns, undefined)).toBeUndefined();
  expect(firstUnreadMessage(turns, 2)).toBe(4);
  expect(turnHolding(turns, firstUnreadMessage(turns, 2))).toBe(3);
  expect(firstUnreadMessage(turns, 4)).toBeUndefined();
  expect(newestMessageId(turns)).toBe(4);
});

it.each(['{no es json', '[]', '{"s1":"otro formato"}'])('conserva los marcadores dañados %s', (raw) => {
  localStorage.setItem('antares.agent.seen', raw);
  expect(() => lastSeenMessage('s1')).toThrow();
  expect(() => markMessagesSeen('s1', 3)).toThrow();
  expect(localStorage.getItem('antares.agent.seen')).toBe(raw);
  localStorage.removeItem('antares.agent.seen');
  markMessagesSeen('s1', 3);
  expect(lastSeenMessage('s1')).toBe(3);
});
