interface MiddleTruncateProps {
  text: string;
  tail?: number;
  title?: string;
  className?: string;
}

export default function MiddleTruncate({ text, tail = 10, title = text, className = '' }: MiddleTruncateProps) {
  const chars = Array.from(text);
  if (chars.length <= tail + 4) {
    return (
      <span className={`block truncate ${className}`} title={title}>
        {text}
      </span>
    );
  }
  return (
    <span className={`flex min-w-0 ${className}`} title={title}>
      <span className="truncate">{chars.slice(0, -tail).join('')}</span>
      <span className="shrink-0 whitespace-pre">{chars.slice(-tail).join('')}</span>
    </span>
  );
}
