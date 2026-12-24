import React, { forwardRef } from 'react';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'nav' | 'card' | 'none';
  size?: 'none' | 'sm' | 'md' | 'lg';
  pending?: boolean;
  pendingLabel?: React.ReactNode;
}

const LABEL_CELL = 'col-start-1 row-start-1 inline-flex items-center justify-center gap-[inherit]';

function renderButtonLabel(children: React.ReactNode, pendingLabel: React.ReactNode, pending = false) {
  if (pendingLabel === undefined) return children;
  return (
    <span className="inline-grid gap-[inherit]">
      <span className={`${LABEL_CELL} ${pending ? 'invisible' : ''}`} aria-hidden={pending || undefined}>{children}</span>
      <span className={`${LABEL_CELL} ${pending ? '' : 'invisible'}`} aria-hidden={!pending || undefined}>{pendingLabel}</span>
    </span>
  );
}

function isAriaTrue(value: ButtonProps['aria-disabled']) {
  return value === true || value === 'true';
}

function blockActivation(event: React.MouseEvent<HTMLButtonElement>) {
  event.preventDefault();
  event.stopPropagation();
}

function activationProps({ onClick, 'aria-disabled': disabled, 'aria-busy': busy, ...props }: ButtonProps) {
  const blocked = isAriaTrue(busy) || isAriaTrue(disabled);
  return {
    ...props,
    'aria-busy': busy,
    'aria-disabled': blocked || disabled,
    onClick: blocked ? blockActivation : onClick,
  };
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  variant = 'primary',
  size = 'md',
  type = 'button',
  className = '',
  pending,
  pendingLabel,
  children,
  ...props
}, ref) {
  const sizeClasses = {
    none: '',
    sm: 'px-3 py-1.5 text-sm',
    md: 'px-5 py-2 text-base',
    lg: 'px-7 py-3 text-md',
  };

  const variants = {
    primary: 'inline-flex items-center justify-center gap-2 rounded-lg text-[var(--text-on-primary)] font-medium bg-[var(--primary-fill)] enabled:[&:not([aria-disabled=true])]:hover:bg-[var(--primary-fill-hover)] disabled:bg-[var(--bg-input)]',
    secondary: 'inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)] enabled:[&:not([aria-disabled=true])]:hover:text-[var(--text-primary)] enabled:[&:not([aria-disabled=true])]:hover:border-[var(--border-medium)]',
    ghost: 'inline-flex items-center justify-center gap-2 rounded-lg bg-transparent text-[var(--text-secondary)] enabled:[&:not([aria-disabled=true])]:hover:bg-[var(--bg-elevated)] enabled:[&:not([aria-disabled=true])]:hover:text-[var(--text-primary)]',
    danger: 'inline-flex items-center justify-center gap-2 rounded-lg bg-transparent text-[var(--accent-red)] border border-[var(--accent-red)] enabled:[&:not([aria-disabled=true])]:hover:bg-[var(--bg-elevated)]',
    nav: 'flex w-full items-center justify-start gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium',
    card: 'block h-auto w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-left enabled:[&:not([aria-disabled=true])]:hover:border-[var(--border-medium)] enabled:[&:not([aria-disabled=true])]:hover:bg-[var(--bg-elevated)]',
    none: '',
  };

  return (
    <button
      ref={ref}
      data-slot="button"
      data-variant={variant}
      type={type}
      className={`transition-[color,background-color,border-color,box-shadow,opacity,transform,scale] ease-[var(--ease-out)] duration-150 disabled:opacity-[0.45] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-base)] ${sizeClasses[size]} ${variants[variant]} ${className}`}
      {...activationProps({ 'aria-busy': pending, ...props })}
    >
      {renderButtonLabel(children, pendingLabel, pending)}
    </button>
  );
});

Button.displayName = 'Button';

export default Button;
