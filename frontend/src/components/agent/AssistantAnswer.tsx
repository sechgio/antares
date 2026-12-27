import MessageActions from './MessageActions';
import MessageMarkdown from './MessageMarkdown';

export default function AssistantAnswer({
  text,
  streaming = false,
  messageId,
}: {
  text: string;
  streaming?: boolean;
  messageId?: number;
}) {
  return (
    <MessageActions text={text} side="assistant" enabled={!streaming}>
      <div className="agent-message-answer min-w-0 text-base leading-relaxed text-[var(--text-primary)]">
        <MessageMarkdown text={text} streaming={streaming} dashboards messageId={messageId} />
      </div>
    </MessageActions>
  );
}
