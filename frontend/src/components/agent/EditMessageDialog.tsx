import { useEffect, useId, useState } from 'react';
import { agentApi } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import { methodLabel } from './methodLabels';

type Review = Awaited<ReturnType<typeof agentApi.agentEditPreview>>;
export type EditTarget = { id: number; text: string };

function undoLabel(effect: Review['effects'][number]) {
  if (effect.status === 'interrupted') return 'Resultado sin confirmar';
  if (effect.status === 'submitted') return 'Enviada, pendiente de confirmación';
  if (effect.undo?.undone_at) return 'Ya se deshizo';
  if (effect.undo?.available)
    return effect.undo.kind === 'delete'
      ? 'Se puede deshacer eliminando el archivo creado'
      : 'Se puede deshacer restaurando la versión anterior';
  return effect.undo?.reason || 'Sin opción de deshacer';
}

export default function EditMessageDialog({
  sessionId,
  target,
  close,
  resend,
}: {
  sessionId: string;
  target: EditTarget;
  close: () => void;
  resend: (revision: string, text: string) => Promise<void>;
}) {
  const title = useId();
  const [text, setText] = useState(target.text);
  const [review, setReview] = useState<Review>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    agentApi.agentEditPreview(sessionId, target.id).then(
      (result) => {
        if (active) setReview(result);
      },
      (cause) => {
        if (active) fail(errorMessage(cause, 'No se pudieron revisar las acciones.'));
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId, target.id, attempt]);

  async function submit() {
    if (!review || busy || !text.trim()) return;
    setBusy(true);
    try {
      await resend(review.revision, text.trim());
    } catch (cause) {
      setBusy(false);
      setReview(undefined);
      fail(errorMessage(cause, 'No se pudo crear la rama.'));
    }
  }

  return (
    <DialogSurface
      portal
      labelledBy={title}
      onClose={() => {
        if (!busy) close();
      }}
      className="max-w-xl space-y-4 p-5"
    >
      <h2 id={title} className="text-lg font-semibold">
        Editar y reenviar
      </h2>
      <textarea
        aria-label="Mensaje corregido"
        className="w-full resize-y rounded-lg border border-[var(--border-control)] bg-[var(--bg-input)] p-3"
        rows={5}
        maxLength={12000}
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
      />
      <p className="text-sm">
        El mensaje corregido abrirá una rama. La conversación original y los cambios realizados se conservarán.
      </p>
      {error ? (
        <div role="alert">
          {error}{' '}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              fail('');
              retry((n) => n + 1);
            }}
          >
            Volver a revisar
          </Button>
        </div>
      ) : !review ? (
        <p role="status">Revisando acciones…</p>
      ) : (
        <>
          {review.attachments && <p>Los adjuntos del pedido original requieren volver a autorizarse en la rama.</p>}
          {review.effects.length ? (
            <section className="space-y-2 text-sm">
              <h3 className="font-medium">Acciones posteriores a tu mensaje</h3>
              <ul className="max-h-52 divide-y divide-[var(--border-subtle)] overflow-y-auto rounded-lg bg-[var(--bg-input)] px-3">
                {review.effects.map((effect, index) => (
                  <li key={index} className="break-words py-2">
                    <p>
                      {methodLabel(effect.name)}
                      {effect.path && ' · ' + effect.path}
                    </p>
                    <p className="text-[var(--text-secondary)]">{undoLabel(effect)}</p>
                  </li>
                ))}
              </ul>
              <p>Puedes deshacer las acciones disponibles desde el chat original si los archivos siguen iguales.</p>
            </section>
          ) : (
            <p className="text-sm">No hay acciones con efectos registradas después de este mensaje.</p>
          )}
        </>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={close}>
          Cancelar
        </Button>
        <Button disabled={!review || !text.trim() || busy} onClick={() => void submit()}>
          Reenviar en una rama
        </Button>
      </div>
    </DialogSurface>
  );
}
