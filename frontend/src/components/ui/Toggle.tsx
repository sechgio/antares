type SwitchSize = 'sm' | 'md';

const SWITCH_SIZES: Record<SwitchSize, { track: string; thumb: string; travel: string }> = {
  sm: { track: 'h-4 w-7', thumb: 'h-3 w-3', travel: 'translateX(12px)' },
  md: { track: 'h-5 w-9', thumb: 'h-4 w-4', travel: 'translateX(16px)' },
};

export function SwitchVisual({ checked, size = 'md', color }: { checked: boolean; size?: SwitchSize; color?: string }) {
  const dims = SWITCH_SIZES[size];
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex ${dims.track} shrink-0 items-center rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out`}
      style={{ backgroundColor: checked ? color || 'var(--accent-primary)' : 'var(--bg-input)' }}
    >
      <span
        className={`pointer-events-none inline-block ${dims.thumb} rounded-full shadow-sm transition-transform duration-200 ease-in-out motion-reduce:transition-none`}
        style={{
          backgroundColor: checked ? 'var(--text-on-accent)' : 'var(--text-muted)',
          transform: checked ? dims.travel : 'translateX(0)',
        }}
      />
    </span>
  );
}

interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  id?: string;
  disabled?: boolean;
  size?: SwitchSize;
  color?: string;
  'aria-label'?: string;
}

export default function Toggle({ checked, onChange, id, disabled, size = 'md', color, 'aria-label': ariaLabel }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      id={id}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-6 shrink-0 items-center justify-center cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-base)] disabled:cursor-not-allowed disabled:opacity-40"
    >
      <SwitchVisual checked={checked} size={size} color={color} />
    </button>
  );
}
