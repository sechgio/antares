import type { ReactNode } from 'react';
import MessageActions from './MessageActions';
import MessageMarkdown from './MessageMarkdown';

export default function AssistantAnswer({
  text,
  streaming = false,
  messageId,
  children,
}: {
  text: string;
  streaming?: boolean;
  messageId?: number;
  children?: ReactNode;
}) {
  return (
    <MessageActions text={text} side="assistant" enabled={!!text && !streaming}>
      <div className="agent-message-answer min-w-0 text-base leading-relaxed text-[var(--text-primary)]">
        {text && <MessageMarkdown text={text} streaming={streaming} dashboards messageId={messageId} />}
        {children}
      </div>
    </MessageActions>
  );
}
