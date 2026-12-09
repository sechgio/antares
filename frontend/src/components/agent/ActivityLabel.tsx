import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { phraseCycle } from './statusPhrase';

const CYCLE_MS = 3500;
const HOLD_MS = 1200;

function useCycledText(text: string): string {
  const [step, setStep] = useState({ text, index: 0 });
  if (step.text !== text) setStep({ text, index: 0 });
  useEffect(() => {
    if (!phraseCycle(text)) return;
    const timer = window.setInterval(
      () => setStep((prev) => ({ text, index: prev.text === text ? prev.index + 1 : 0 })),
      CYCLE_MS,
    );
    return () => window.clearInterval(timer);
  }, [text]);
  const bank = phraseCycle(text);
  if (!bank || step.text !== text) return text;
  return bank[(bank.indexOf(text) + step.index) % bank.length];
}

const ELAPSED_FROM_S = 3;

export function ElapsedTime({ since }: { since?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  if (!since) return null;
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  if (seconds < ELAPSED_FROM_S) return null;
  const text =
    seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`;
  return (
    <span aria-hidden="true" className="shrink-0 text-sm tabular-nums text-[var(--text-muted)]">
      · {text}
    </span>
  );
}

type Roll = { current: string; previous?: string; since: number };

export default function ActivityLabel({ text, className = '' }: { text: string; className?: string }) {
  const shown = useCycledText(text);
  const [roll, setRoll] = useState<Roll>(() => ({ current: shown, since: Date.now() }));
  const [, wake] = useState(0);
  const [width, setWidth] = useState<number>();
  const labelRef = useRef<HTMLSpanElement>(null);
  const holdLeft = (now = Date.now()) => (phraseCycle(roll.current) ? 0 : HOLD_MS - (now - roll.since));
  if (roll.current !== shown && holdLeft() <= 0) {
    setRoll({ current: shown, previous: roll.current, since: Date.now() });
  }
  useLayoutEffect(() => {
    const measure = () => {
      if (labelRef.current) setWidth(labelRef.current.scrollWidth + 1);
    };
    measure();
    let live = true;
    void document.fonts?.ready.then(() => live && measure());
    return () => {
      live = false;
    };
  }, [roll.current]);
  useEffect(() => {
    const left = roll.current === shown ? 0 : holdLeft();
    if (left <= 0) return;
    const timer = window.setTimeout(() => wake((n) => n + 1), left);
    return () => window.clearTimeout(timer);
  });
  return (
    <span className={`agent-activity-frame ${className}`} style={width ? { width } : undefined}>
      <span key={roll.current} className="agent-activity-roll" data-previous={roll.previous}>
        <span ref={labelRef} className="agent-activity-label agent-activity-shimmer inline-block max-w-full truncate align-top">
          {roll.current}
        </span>
      </span>
    </span>
  );
}
