import { Brain } from 'lucide-react';
import { thinkingPhrase } from './statusPhrase';
import ActivityLabel from './ActivityLabel';

export function ThinkingStatus({ seed }: { seed: string }) {
  return (
    <p className="flex min-h-6 items-center gap-2 py-0.5 text-base leading-relaxed text-[var(--text-muted)]" role="status">
      <Brain size={14} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
      <ActivityLabel text={thinkingPhrase(seed)} />
    </p>
  );
}
