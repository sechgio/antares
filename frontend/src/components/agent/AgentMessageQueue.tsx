import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CornerDownRight,
  ListOrdered,
  Paperclip,
  Pause,
  Pencil,
  Play,
  X,
} from 'lucide-react';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';
import { toggleId } from './SidebarItemMenu';
import type { useAgentMessageQueue } from './useAgentMessageQueue';
import type { useAgentTranscript } from './useAgentTranscript';
import { ATTACHMENT_ONLY_LABEL } from './useAgentMessageQueue';

export function AgentMessageQueue({
  queue,
  transcript,
  sessionId,
  modelBusy,
}: {
  queue: ReturnType<typeof useAgentMessageQueue>;
  transcript: ReturnType<typeof useAgentTranscript>;
  sessionId: string;
  modelBusy: boolean;
}) {
  const {
    queuedForSession,
    pausedQueues,
    queuePaused,
    setPausedQueues,
    queueEdit,
    setQueueEdit,
    updateQueuedText,
    requestsInFlightRef,
    stopping,
    sendReceipts,
    retrySend,
    sendToSession,
    replaceQueuedFiles,
    moveQueued,
    sendingCorrection,
    sendCorrection,
    setQueued,
  } = queue;
  const { running, pending } = transcript;
  return (
    <>
      {(queuedForSession.length > 0 || pausedQueues.includes(sessionId)) && (
        <section
          aria-label="Mensajes en cola"
          className="agent-queue mb-2 overflow-hidden rounded-xl border border-[var(--border-subtle)]"
        >
          <div className="flex items-center gap-2 px-3 py-2 text-[12px] text-[var(--text-secondary)]">
            <ListOrdered size={14} aria-hidden="true" />
            <span className="font-medium">En cola</span>
            <span
              className="tabular-nums"
              aria-label={`${queuedForSession.length} mensaje${queuedForSession.length === 1 ? '' : 's'} pendiente${queuedForSession.length === 1 ? '' : 's'}`}
            >
              {queuedForSession.length}
            </span>
            <span className="ml-auto text-[11px] text-[var(--text-muted)]">
              {queuePaused ? 'En pausa' : 'Pendientes de envío'}
            </span>
            <Button
              variant="ghost"
              size="sm"
              aria-label={pausedQueues.includes(sessionId) ? 'Reanudar mensajes en cola' : 'Pausar mensajes en cola'}
              onClick={() => setPausedQueues((ids) => toggleId(ids, sessionId, !ids.includes(sessionId)))}
            >
              {pausedQueues.includes(sessionId) ? <Play size={13} /> : <Pause size={13} />}
            </Button>
          </div>
          {queueEdit?.session === sessionId && (
            <div className="space-y-1 px-3 pb-2">
              <Textarea
                aria-label="Editar mensaje en cola"
                value={queueEdit.text}
                rows={2}
                onChange={(event) => setQueueEdit({ ...queueEdit, text: event.target.value })}
                className="w-full"
              />
              <div className="flex justify-end gap-1">
                <Button variant="ghost" size="sm" onClick={() => setQueueEdit(null)}>
                  Cancelar edición
                </Button>
                <Button size="sm" onClick={updateQueuedText} disabled={!queueEdit.text.trim()}>
                  Guardar mensaje
                </Button>
              </div>
            </div>
          )}
          <ol aria-label="Orden de envío" className="custom-scrollbar max-h-40 overflow-y-auto px-1 pb-1">
            {queuedForSession.map((item, idx) => (
              <li
                key={item.requestId}
                className="agent-queue-item flex min-w-0 items-start gap-2 rounded-lg px-2 py-2 text-[12px] text-[var(--text-secondary)]"
              >
                <span
                  aria-hidden="true"
                  className="w-4 shrink-0 pt-0.5 text-center text-[11px] tabular-nums text-[var(--text-muted)]"
                >
                  {idx + 1}
                </span>
                <div className="min-w-0 flex-1">
                  {requestsInFlightRef.current.has(JSON.stringify([item.session, item.requestId])) ? (
                    <p className="line-clamp-2 break-words" title={item.text}>
                      Enviando: {item.text || ATTACHMENT_ONLY_LABEL}
                    </p>
                  ) : item.failed ? (
                    <button
                      type="button"
                      className="line-clamp-2 break-words text-left text-[var(--accent-yellow)]"
                      title="Reintentar el envío pendiente"
                      disabled={modelBusy || stopping || item.needsFiles}
                      onClick={() => {
                        const receipt = sendReceipts.find(
                          (entry) => entry.intent.session === item.session && entry.intent.requestId === item.requestId,
                        );
                        if (receipt) void retrySend(receipt.intent);
                        else
                          void sendToSession({
                            session: item.session,
                            text: item.text,
                            requestId: item.requestId,
                            attachments: item.attachments ?? [],
                            correction: item.correction === true,
                            delivery: item.delivery,
                          });
                      }}
                    >
                      {item.text || ATTACHMENT_ONLY_LABEL}
                    </button>
                  ) : (
                    <details className="group/queued">
                      <summary
                        className="flex cursor-pointer list-none items-start gap-1 rounded-sm"
                        title="Ver mensaje completo"
                      >
                        <span className="min-w-0 flex-1 line-clamp-2 break-words [overflow-wrap:anywhere] group-open/queued:line-clamp-none group-open/queued:whitespace-pre-wrap">
                          {item.text || ATTACHMENT_ONLY_LABEL}
                        </span>
                        <ChevronDown
                          size={12}
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-[var(--text-muted)] transition-transform group-open/queued:rotate-180"
                        />
                      </summary>
                    </details>
                  )}
                  <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                    <span>
                      {requestsInFlightRef.current.has(JSON.stringify([item.session, item.requestId]))
                        ? 'Enviando…'
                        : item.failed
                          ? 'Revisar envío'
                          : item.correction
                            ? 'Indicación pendiente'
                            : idx === 0 && !queuePaused
                              ? 'A continuación'
                              : 'En espera'}
                    </span>
                    {!!item.attachments?.length && (
                      <span className="inline-flex items-center gap-1">
                        <Paperclip size={10} aria-hidden="true" />
                        {item.attachments.length} adjunto{item.attachments.length === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                  {item.needsFiles && (
                    <Button size="sm" variant="ghost" onClick={() => void replaceQueuedFiles(item)}>
                      Volver a adjuntar archivos
                    </Button>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {!item.failed && (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Editar en cola"
                        disabled={queueEdit !== null}
                        onClick={() => setQueueEdit({ session: item.session, id: item.requestId, text: item.text })}
                      >
                        <Pencil size={12} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Subir en la cola"
                        disabled={idx === 0 || queuedForSession[idx - 1]?.failed}
                        onClick={() => moveQueued(item, queuedForSession[idx - 1])}
                      >
                        <ArrowUp size={12} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Bajar en la cola"
                        disabled={idx === queuedForSession.length - 1 || queuedForSession[idx + 1]?.failed}
                        onClick={() => moveQueued(item, queuedForSession[idx + 1])}
                      >
                        <ArrowDown size={12} />
                      </Button>
                    </>
                  )}
                  {(running || pending.length > 0) && !item.failed && (
                    <button
                      type="button"
                      className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
                      aria-label="Enviar como corrección"
                      title="Enviar ahora como corrección del encargo en curso"
                      disabled={sendingCorrection || stopping || queueEdit?.id === item.requestId}
                      onClick={() => void sendCorrection(item)}
                    >
                      <CornerDownRight size={12} />
                      <span className="hidden text-[11px] sm:inline">Indicar ahora</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="flex size-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
                    aria-label="Quitar de la cola"
                    title="Quitar de la cola"
                    disabled={
                      queueEdit?.id === item.requestId ||
                      requestsInFlightRef.current.has(JSON.stringify([item.session, item.requestId]))
                    }
                    onClick={() => setQueued((q) => q.filter((i) => i !== item))}
                  >
                    <X size={13} />
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

export function AgentSendReceipts({
  queue,
  modelBusy,
}: {
  queue: ReturnType<typeof useAgentMessageQueue>;
  modelBusy: boolean;
}) {
  const { visibleReceipts, receiptsQuiet, sending, sendingCorrection, stopping, retrySend } = queue;
  return (
    <>
      {visibleReceipts.length > 0 && (
        <div
          role="region"
          aria-label="Estado de los envíos"
          tabIndex={receiptsQuiet ? undefined : 0}
          className={`${receiptsQuiet ? 'sr-only ' : ''}custom-scrollbar max-h-36 space-y-2 overflow-y-auto px-3 pt-2`}
        >
          {visibleReceipts.map((receipt) => (
            <div
              key={receipt.intent.requestId}
              className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[12px] leading-5 text-[var(--text-secondary)]"
            >
              <p role="status" aria-live="polite" aria-atomic="true" className="min-w-0 flex-1">
                {receipt.phase === 'sending'
                  ? receipt.intent.correction
                    ? 'Enviando indicación…'
                    : 'Enviando mensaje…'
                  : receipt.phase === 'received'
                    ? receipt.intent.correction
                      ? 'Indicación recibida.'
                      : 'Mensaje recibido.'
                    : receipt.intent.correction
                      ? 'Indicación sin confirmar.'
                      : 'Recepción sin confirmar.'}
                <span className="ml-1 break-words text-[var(--text-muted)]">
                  «{receipt.intent.text.slice(0, 100) || ATTACHMENT_ONLY_LABEL}
                  {receipt.intent.text.length > 100 ? '…' : ''}»
                  {receipt.intent.attachments.length > 0 &&
                    ` · ${receipt.intent.attachments.length} adjunto${receipt.intent.attachments.length === 1 ? '' : 's'}`}
                </span>
              </p>
              {receipt.phase === 'unconfirmed' && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Reintentar envío: ${receipt.intent.text || ATTACHMENT_ONLY_LABEL}`}
                    title={receipt.reason}
                    disabled={sending || sendingCorrection || modelBusy || stopping}
                    onClick={() => void retrySend(receipt.intent)}
                  >
                    Reintentar
                  </Button>
                  <p className="w-full text-[11px] text-[var(--text-muted)]">{receipt.reason}</p>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
