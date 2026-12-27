import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

const copyFailure = 'No se pudo copiar al portapapeles.';

export function copyToast(success: boolean, message: string) {
  return success
    ? { message, type: 'success' as const }
    : { message: copyFailure, type: 'error' as const };
}

export async function writeClipboard(text: string, html?: string): Promise<void> {
  if (html && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    return navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([text], { type: 'text/plain' }),
    })]);
  }
  return navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('Portapapeles no disponible'));
}

export function useCopy() {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copied = status === 'copied';
  useEffect(function resetConfirmation() {
    if (!copied) return;
    const timer = window.setTimeout(() => setStatus('idle'), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = (text: string, html?: string) => writeClipboard(text, html).then(
    () => { setStatus('copied'); return true; },
    () => { setStatus('failed'); return false; },
  );
  const error = status === 'failed' && <span role="alert">{copyFailure}</span>;
  return { copied, copy, error, Icon: copied ? Check : Copy };
}

export default function CopyButton({ text, html, label = 'Copiar respuesta', className = 'group-hover:opacity-100' }: { text: string; html?: string; label?: string; className?: string }) {
  const { copied, copy, Icon, error } = useCopy();
  const title = copied ? 'Copiado' : label;
  return <>
    <button type="button" aria-label={title} title={title} onClick={() => copy(text, html)}
      className={`flex size-6 items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] focus-visible:opacity-100 [@media(hover:none)]:opacity-100 ${className}`}>
      <Icon size={14} className={copied ? 'text-[var(--accent-green)]' : undefined} />
    </button>
    {copied && <span role="status" className="sr-only">Copiado</span>}
    {error}
  </>;
}
