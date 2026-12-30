import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { agentApi } from '../../api/agentApi';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';

export default function SideChat({
  sessionId,
  modal,
  close,
  bring,
}: {
  sessionId: string;
  modal: boolean;
  close: () => void;
  bring: (answer: string) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [question, setQuestion] = useState('');
  const [response, setResponse] = useState<Awaited<ReturnType<typeof agentApi.agentSideChat>>>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  useFocusTrap(panel, modal, input);
  useEffect(() => {
    input.current?.focus();
  }, []);
  async function ask() {
    if (!question.trim() || busy) return;
    setBusy(true);
    fail('');
    try {
      setResponse(await agentApi.agentSideChat(sessionId, question.trim()));
    } catch (cause) {
      fail(errorMessage(cause, 'No se pudo consultar el chat lateral.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside
      ref={panel}
      role={modal ? 'dialog' : undefined}
      aria-modal={modal || undefined}
      aria-label="Chat lateral"
      className="flex w-[340px] shrink-0 flex-col gap-3 overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 max-lg:absolute max-lg:inset-0 max-lg:z-30 max-lg:w-full"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <header className="flex items-center justify-between">
        <h2 className="font-semibold">Chat lateral</h2>
        <Button variant="ghost" size="sm" aria-label="Cerrar chat lateral" onClick={close}>
          <X size={16} />
        </Button>
      </header>
      <p className="text-sm text-[var(--text-secondary)]">
        Solo lectura. Consulta los mensajes recientes sin usar herramientas ni cambiar el chat principal.
      </p>
      <textarea
        ref={input}
        aria-label="Pregunta lateral"
        placeholder="Pregunta sobre esta conversación"
        rows={4}
        maxLength={4000}
        className="w-full resize-y rounded-lg border border-[var(--border-control)] bg-[var(--bg-input)] p-3"
        value={question}
        disabled={busy}
        onChange={(event) => setQuestion(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void ask();
          }
        }}
      />
      <Button className="self-end" size="sm" disabled={!question.trim() || busy} onClick={() => void ask()}>
        Preguntar
      </Button>
      {busy && <p role="status">Consultando la conversación…</p>}
      {error && <p role="alert">{error}</p>}
      {response && (
        <>
          {response.truncated && <p className="text-sm">Solo se usó el tramo más reciente del historial.</p>}
          <p className="whitespace-pre-wrap break-words text-base leading-relaxed" aria-live="polite">
            {response.answer}
          </p>
          <Button variant="secondary" disabled={busy} onClick={() => bring(response.answer)}>
            Traer al chat principal
          </Button>
        </>
      )}
    </aside>
  );
}
