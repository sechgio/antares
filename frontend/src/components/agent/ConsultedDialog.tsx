import { useEffect, useId, useState } from 'react';
import { agentApi, type ConsultedEdit, type ConsultedMemory } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import Textarea from '../ui/Textarea';
import { MemoryOrigin } from './MemoryOrigin';
import { memoryText } from './memoryCorrection';

function Entry({
  row,
  busy,
  save,
  close,
}: {
  row: ConsultedMemory;
  busy: boolean;
  save: (edit: ConsultedEdit) => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState<string>();
  const { current, message_origin: origin } = row;
  const work = row.via === 'context' && current?.kind === 'workstream' ? current : undefined;
  const field =
    work?.workstream_status === 'activo'
      ? 'next_step'
      : work?.workstream_status === 'necesita_usuario'
        ? 'needs'
        : current?.kind === 'procedure'
          ? 'when'
          : 'content';
  const text = field === 'next_step' || field === 'needs' ? (work?.[field] ?? '') : current ? memoryText(current) : '';
  return (
    <li className="space-y-2 break-words border-t border-[var(--border-subtle)] py-3">
      <h3 className="font-medium">
        {row.title || 'Recuerdo no disponible'} · v{row.version}
      </h3>
      <p className="text-xs text-[var(--text-secondary)]">
        {row.confidence === 'confirmed' ? 'Confirmado' : 'Inferido'} · {row.via === 'context' ? 'Contexto' : 'Búsqueda'}
        {row.scope === 'shared' && ' · Compartido en solo lectura'}
      </p>
      <p className="whitespace-pre-wrap">{row.text ?? 'Ya no se puede consultar esta versión.'}</p>
      <p className="text-xs text-[var(--text-secondary)]">
        {origin ? (
          <MemoryOrigin session={origin.session_id} message={origin.message_id} close={close} />
        ) : row.session_origin ? (
          <MemoryOrigin session={row.session_origin} close={close} />
        ) : (
          'Sin enlace de origen disponible'
        )}
      </p>
      {current && (
        <fieldset disabled={busy} className="min-w-0 space-y-2">
          {current.version !== row.version && (
            <p>
              Versión actual · v{current.version} · {text}
            </p>
          )}
          {current.status !== 'active' ? (
            <p>Fuera de uso</p>
          ) : draft === undefined ? (
            <>
              <Button size="sm" variant="secondary" onClick={() => setDraft(text)}>
                Corregir
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  save({
                    id: row.id,
                    version: current.version,
                    action: 'disable',
                  })
                }
              >
                Olvidar
              </Button>
            </>
          ) : (
            <>
              <Textarea
                className="w-full"
                aria-label={
                  field === 'next_step' ? 'Siguiente paso' : field === 'needs' ? 'Qué necesita de ti' : 'Corrección'
                }
                value={draft}
                maxLength={work ? 300 : 2000}
                onChange={(event) => setDraft(event.target.value)}
              />
              <Button
                size="sm"
                disabled={!draft.trim()}
                onClick={() =>
                  save({
                    id: row.id,
                    version: current.version,
                    action: 'edit',
                    [field]: draft.trim(),
                  })
                }
              >
                Guardar corrección
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDraft(undefined)}>
                Cancelar
              </Button>
            </>
          )}
        </fieldset>
      )}
    </li>
  );
}

export default function ConsultedDialog({
  session,
  message,
  close,
}: {
  session: string;
  message: number;
  close: () => void;
}) {
  const title = useId();
  const [rows, setRows] = useState<ConsultedMemory[]>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void agentApi.agentMemoryConsulted(session, message).then(
      (result) => {
        if (active) setRows(result.items);
      },
      (cause) => {
        if (active) fail(errorMessage(cause, 'No se pudo leer la memoria usada.'));
      },
    );
    return () => {
      active = false;
    };
  }, [session, message]);
  async function save(edit: ConsultedEdit) {
    setBusy(true);
    fail('');
    try {
      setRows((await agentApi.agentMemoryConsulted(session, message, edit)).items);
    } catch (cause) {
      fail(errorMessage(cause, 'No se pudo modificar el recuerdo.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <DialogSurface portal labelledBy={title} onClose={close} className="max-w-lg space-y-3 p-5 text-sm">
      <h2 id={title} className="text-lg font-semibold">
        Memoria usada
      </h2>
      {error && <p role="alert">{error}</p>}
      {!error && !rows && <p role="status">Consultando recuerdos…</p>}
      {rows?.length === 0 && <p>Esta respuesta no tiene recuerdos consultados disponibles.</p>}
      {!!rows?.length && (
        <>
          <p>Estos recuerdos se consultaron al responder. Olvidar los desactiva y conserva las versiones en Memoria.</p>
          <ul className="max-h-[50vh] overflow-y-auto">
            {rows.map((row) => (
              <Entry
                key={[row.id, row.version, row.via, row.current?.version].join('-')}
                row={row}
                busy={busy}
                save={save}
                close={close}
              />
            ))}
          </ul>
        </>
      )}
      <Button size="sm" variant="secondary" onClick={close}>
        Cerrar
      </Button>
    </DialogSurface>
  );
}
