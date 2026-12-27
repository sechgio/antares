import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../hooks/useDialog';
import { useFocusTrap } from '../../hooks/useFocusTrap';

const DIALOG_LAYERS = { dialog: 'z-modal', alertdialog: 'z-confirmation' };

function dismissWithEscape(event: KeyboardEvent, onClose: () => void, confirmation: boolean) {
  if (event.defaultPrevented) return;
  if (confirmation) {
    event.preventDefault();
    event.stopPropagation();
  }
  onClose();
}

export function DialogSurface({ children, onClose, onBackdropClose = onClose, labelledBy, role = 'dialog', className = 'max-w-[28rem] p-5', portal = false, closing = false }: {
  children: ReactNode; onClose: () => void; onBackdropClose?: () => void; labelledBy: string; role?: 'dialog' | 'alertdialog'; className?: string; portal?: boolean; closing?: boolean;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmation = role === 'alertdialog';

  useFocusTrap(dialogRef, !closing);

  useEffect(() => {
    if (closing) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismissWithEscape(e, onClose, confirmation);
    };
    window.addEventListener('keydown', onKey, confirmation);
    return () => window.removeEventListener('keydown', onKey, confirmation);
  }, [closing, confirmation, onClose]);

  const surface = (
    <div ref={overlayRef} data-testid="app-dialog-overlay"
      data-closing={closing || undefined} aria-hidden={closing} inert={closing}
      className={`app-dialog-overlay fixed inset-0 flex items-center justify-center p-4 animate-fade-in ${DIALOG_LAYERS[role]}`}
      style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 88%, transparent)', backdropFilter: 'blur(6px)' }}
      onClick={(e) => { if (e.target === overlayRef.current) onBackdropClose(); }}>
      <div ref={dialogRef} data-testid="app-dialog" className={`app-dialog-panel w-full min-w-0 max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-xl animate-scale-in ${className}`}
        tabIndex={-1} style={{ backgroundColor: 'var(--bg-base)', color: 'var(--text-primary)',
          border: '1px solid var(--border-subtle)' }}
        role={role} aria-modal="true" aria-labelledby={labelledBy}>
        {children}
      </div>
    </div>
  );
  return portal ? createPortal(surface, document.body) : surface;
}

export default function Dialog() {
  const { isOpen, options, closeDialog } = useDialog();

  if (!options) return null;
  const closing = !isOpen;

  const {
    title,
    description,
    confirmLabel = 'Aceptar',
    cancelLabel = 'Cancelar',
    type = 'confirm',
    onConfirm,
    onCancel,
  } = options;

  const handleConfirm = () => {
    onConfirm?.();
    closeDialog();
  };

  const handleCancel = () => {
    onCancel?.();
    closeDialog();
  };

  const isDestructive = type === 'destructive';

  return (
    <DialogSurface portal onClose={closeDialog} onBackdropClose={handleCancel} labelledBy="app-dialog-title" role="alertdialog"
      closing={closing} className="max-w-[26rem] p-5">
      <h3 id="app-dialog-title" className="text-md font-semibold leading-snug" style={{ color: 'var(--text-primary)' }}>
        {title}
      </h3>
      {description && (
        <p className="mt-1.5 text-sm leading-relaxed break-words" style={{ color: 'var(--text-secondary)' }}>
          {description}
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
        {type !== 'alert' && (
          <button
            type="button"
            onClick={handleCancel}
            className="rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-3.5 py-1.5 text-sm font-medium text-[var(--text-primary)] transition-[color,background-color,transform] duration-150 ease-[var(--ease-out)] hover:bg-[var(--bg-input)] active:scale-[0.98] motion-reduce:active:scale-100"
          >
            {cancelLabel}
          </button>
        )}
        <button
          type="button"
          onClick={handleConfirm}
          className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-[opacity,transform] duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-[0.98] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] ${isDestructive
            ? 'bg-[var(--danger-fill)] text-[var(--text-on-danger)]'
            : 'bg-[var(--primary-fill)] text-[var(--text-on-primary)]'}`}
        >
          {confirmLabel}
        </button>
      </div>
    </DialogSurface>
  );
}
