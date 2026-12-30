import { createContext } from 'react';

export const ConversationActions = createContext<{
  fork: (messageId: number) => void;
  edit: (messageId: number, text: string) => void;
  sideChat: () => void;
} | null>(null);
