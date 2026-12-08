import { useEffect, useRef, useState } from 'react';
import { Loader2, Send } from 'lucide-react';
import { errorMessage } from '@/utils/errors';

interface CommentPopoverProps {
  label: string;
  x: number;
  y: number;
  onCancel: () => void;
  onSend: (text: string) => Promise<void>;
}

export default function CommentPopover({ label, x, y, onCancel, onSend }: CommentPopoverProps) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const boxRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => boxRef.current?.focus(), []);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setFailure('');
    try {
      await onSend(text);
    } catch (err) {
      setFailure(errorMessage(err, 'No se pudo enviar el comentario'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="ds-comment"
      role="dialog"
      aria-label="Comentario para el agente"
      style={{ left: x, top: y }}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <span className="ds-comment-target">{label}</span>
      <textarea
        ref={boxRef}
        aria-label="Comentario"
        placeholder="¿Qué quieres cambiar aquí?"
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      {failure && (
        <p className="ds-comment-error" role="alert">
          {failure}
        </p>
      )}
      <div className="ds-comment-actions">
        <button type="button" className="ds-tool" onClick={onCancel}>
          Cancelar
        </button>
        <button type="submit" className="ds-tool ds-primary" disabled={!text.trim() || busy}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          Enviar al chat
        </button>
      </div>
    </form>
  );
}
