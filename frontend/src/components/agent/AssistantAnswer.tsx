import type { ReactNode } from 'react';
import MessageActions from './MessageActions';
import MessageMarkdown from './MessageMarkdown';

export default function AssistantAnswer({
  text,
  streaming = false,
  messageId,
  feedbackId,
  children,
}: {
  text: string;
  streaming?: boolean;
  messageId?: number;
  feedbackId?: number;
  children?: ReactNode;
}) {
  return (
    <MessageActions text={text} side="assistant" entryId={messageId} messageId={feedbackId ?? messageId} enabled={!!text && !streaming}>
      <div className="agent-message-answer min-w-0 text-base leading-relaxed text-[var(--text-primary)]">
        {text && <MessageMarkdown text={text} streaming={streaming} dashboards messageId={messageId} />}
        {children}
      </div>
    </MessageActions>
  );
}
