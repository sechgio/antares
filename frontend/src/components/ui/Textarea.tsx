import React, { forwardRef } from 'react';

interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  className?: string;
}

const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(({ className = '', ...props }, ref) => (
  <textarea
    ref={ref}
    data-slot="textarea"
    className={`rounded-lg border border-[var(--border-control)] bg-[var(--bg-elevated)] px-3 py-2 text-base text-[var(--text-primary)] outline-none transition-[border-color,box-shadow] duration-150 ease-[var(--ease-out)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:shadow-focus focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--bg-base)] ${className}`}
    {...props}
  />
));

Textarea.displayName = 'Textarea';
export default Textarea;
