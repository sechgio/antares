import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BookmarkCheck, Undo2 } from 'lucide-react';
import { agentApi, type MemoryCard, type MemoryDecision } from '../../api/agentApi';
import Button from '../ui/Button';

type Feedback = {
  cards: MemoryCard[];
  busy: boolean;
  notice?: { message: number; text: string };
  decide: (card: MemoryCard, action: MemoryDecision) => void;
};

const FeedbackContext = createContext<Feedback | null>(null);

export function FeedbackProvider({
  sessionId,
  revision,
  children,
}: {
  sessionId: string;
  revision: string;
  children: ReactNode;
}) {
  const [data, setData] = useState<{ session: string; cards: MemoryCard[]; notice?: Feedback['notice'] }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const changing = useRef(false);
  useLayoutEffect(() => {
    sequence.current++;
    changing.current = false;
    setBusy(false);
    setData(undefined);
    setError('');
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId || changing.current) return;
    const request = ++sequence.current;
    setError('');
    void agentApi
      .agentMemoryFeedback(sessionId)
      .then(({ cards }) => {
        if (sequence.current === request) setData({ session: sessionId, cards });
      })
      .catch(() => {
        if (sequence.current === request) setError('No se pudieron consultar las propuestas de memoria.');
      });
  }, [sessionId, revision]);

  async function decide(card: MemoryCard, action: MemoryDecision) {
    changing.current = true;
    const request = ++sequence.current;
    setBusy(true);
    setError('');
    try {
      const { cards } = await agentApi.agentMemoryFeedback(sessionId, card.id, action);
      if (request !== sequence.current) return;
      const text =
        action === 'undo'
          ? 'Cambio deshecho'
          : action === 'reject'
            ? 'Se omitirá esta sugerencia'
            : action === 'once' && card.status !== 'review'
              ? 'Solo esta vez. No se guardó la preferencia.'
              : '';
      setData({ session: sessionId, cards, notice: { message: card.message_id, text } });
    } catch {
      if (request === sequence.current) setError('No se pudo aplicar el cambio. Revisa la versión vigente en Memoria.');
    } finally {
      if (request === sequence.current) {
        changing.current = false;
        setBusy(false);
      }
    }
  }
  const value = data?.session === sessionId && sessionId ? { ...data, busy, decide } : null;
  return (
    <FeedbackContext.Provider value={value}>
      {error && sessionId && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
      {children}
    </FeedbackContext.Provider>
  );
}

export function MemoryFeedback({ messageId }: { messageId?: number }) {
  const feedback = useContext(FeedbackContext);
  if (!feedback || !messageId) return null;
  const { cards, busy, decide, notice } = feedback;
  return (
    <>
      {notice?.message === messageId && notice.text && (
        <p role="status" className="text-sm">
          {notice.text}
        </p>
      )}
      {cards
        .filter((card) => card.message_id === messageId)
        .map((card) => {
          const saved = card.status === 'saved';
          const review = card.status === 'review';
          const heading = saved
            ? 'Memoria actualizada'
            : review
              ? 'Revisión sugerida'
              : '¿Guardo esto para próximas conversaciones?';
          return (
            <section
              key={card.id}
              aria-label={heading}
              className="max-w-xl space-y-2 rounded-xl border border-[var(--border-subtle)] p-3 text-sm"
            >
              <div className="flex items-center gap-2 font-medium">
                <BookmarkCheck size={16} aria-hidden className="shrink-0" />
                <span>{heading}</span>
              </div>
              <div className="break-words text-[var(--text-secondary)]">
                {review
                  ? card.title
                  : saved
                    ? 'Próximas conversaciones de este agente'
                    : card.status === 'inferred'
                      ? 'Formato solicitado en tres entregas · Pendiente de confirmar'
                      : 'Solo para este encargo hasta que guardes la preferencia'}
              </div>
              {card.previous && <p className="break-words text-[var(--text-secondary)]">Antes · {card.previous}</p>}
              <p className="whitespace-pre-wrap break-words">{card.content}</p>
              <div className="flex flex-wrap gap-2">
                {saved ? (
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide(card, 'undo')}>
                    <Undo2 size={14} aria-hidden /> Deshacer
                  </Button>
                ) : review ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide(card, 'once')}>
                    Cerrar
                  </Button>
                ) : (
                  <>
                    <Button size="sm" disabled={busy} onClick={() => decide(card, 'save')}>
                      Guardar
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide(card, 'once')}>
                      Solo esta vez
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide(card, 'reject')}>
                      No volver a proponer
                    </Button>
                  </>
                )}
              </div>
            </section>
          );
        })}
    </>
  );
}
