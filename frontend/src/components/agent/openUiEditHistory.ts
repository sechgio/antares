import { createContext } from 'react';
import type { AgentMessage } from '../../api/agentApi';

export const OpenUiEditHistory = createContext<readonly AgentMessage[]>([]);

const EMPTY: readonly AgentMessage[] = [];

export function editHistoryFor(loaded: boolean, earlier: AgentMessage[] | undefined, messages: AgentMessage[]) {
  return loaded ? (earlier ?? messages) : EMPTY;
}
