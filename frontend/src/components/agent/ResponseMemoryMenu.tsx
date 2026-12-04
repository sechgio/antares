import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { Brain, Ellipsis, X } from 'lucide-react';
import { agentApi, type AgentMemoryConsultation, type AgentMemoryItem } from '../../api/agentApi';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import Textarea from '../ui/Textarea';
import { memoryCorrection, memoryText } from './memoryCorrection';

const scopeLabels = { general: 'Memoria general', bot: 'Bot', shared: 'Compartido con este Bot' };
const editsNextStep = (item: AgentMemoryItem, via: AgentMemoryConsultation['via']) =>
  item.kind === 'workstream' && item.workstream_status === 'activo' && via === 'context';
const consultationKey = (id: string, version: number, via: AgentMemoryConsultation['via']) => `${id}:${version}:${via}`;

export default function ResponseMemoryMenu({
  sessionId,
  messageId,
  onOrigin,
}: {
  sessionId: string;
  messageId: number;
  onOrigin?: (session: string, message: number) => void;
}) {
  const menu = useAnchoredPopover({ align: 'end', estimatedWidth: 180, estimatedHeight: 46 });
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AgentMemoryConsultation[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null);
  const title = useId();

  const close = () => {
    setOpen(false);
    setEditing(null);
    setItems([]);
  };

  const read = async (edit?: Parameters<typeof agentApi.agentMemoryConsulted>[2]) => {
    setBusy(true);
    setError('');
    try {
      const { items } = await agentApi.agentMemoryConsulted(sessionId, messageId, edit);
      setItems(items);
      setEditing(null);
      return items;
    } catch (err) {
      setItems([]);
      setEditing(null);
      setError(errorMessage(err, 'No se pudo consultar la memoria de esta respuesta'));
    } finally {
      setBusy(false);
    }
  };

  const openMemory = async (id: string) => {
    const refreshed = await read();
    const item = refreshed?.find((row) => row.id === id)?.current;
    if (!item) return;
    close();
    window.dispatchEvent(new CustomEvent('agent:open-memory', { detail: { sessionId, item } }));
  };

  return (
    <>
      <Button
        ref={menu.triggerRef}
        size="none"
        variant="ghost"
        aria-label="Opciones de la respuesta"
        aria-expanded={menu.isOpen}
        onClick={menu.toggle}
        className="mt-2 size-5 shrink-0"
      >
        <Ellipsis size={14} aria-hidden="true" />
      </Button>
      {menu.isOpen &&
        createPortal(
          <div
            ref={menu.popupRef}
            className="fixed z-menu-raised rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 shadow-lg"
            style={{
              top: menu.position?.top,
              left: menu.position?.left,
              visibility: menu.position ? 'visible' : 'hidden',
            }}
          >
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                menu.close();
                setOpen(true);
                void read();
              }}
            >
              <Brain size={14} aria-hidden="true" /> Memoria consultada
            </Button>
          </div>,
          document.body,
        )}
      {open && (
        <DialogSurface portal labelledBy={title} onClose={close} className="max-w-lg p-4">
          <header className="mb-2 flex items-center justify-between">
            <h2 id={title} className="text-md font-semibold">
              Memoria consultada
            </h2>
            <Button size="sm" variant="ghost" aria-label="Cerrar memoria consultada" onClick={close}>
              <X size={14} />
            </Button>
          </header>
          <p className="mb-2 text-sm text-[var(--text-secondary)]">Recuerdos enviados al modelo en este turno.</p>
          {busy && (
            <p role="status" className="text-sm text-[var(--text-secondary)]">
              Consultando memoria…
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-[var(--accent-red)]">
              {error}
            </p>
          )}
          {!busy && !error && items.length === 0 && (
            <p className="text-sm text-[var(--text-secondary)]">No hay recuerdos registrados para esta respuesta.</p>
          )}
          <ul className="max-h-[60vh] divide-y divide-[var(--border-subtle)] overflow-y-auto">
            {items.map(({ id, version, scope, title, text, confidence, via, message_origin: origin, current }) => (
              <li key={consultationKey(id, version, via)} className="space-y-1 py-2 text-sm">
                <p className="font-medium">
                  {' '}
                  {title ?? 'Recuerdo no disponible'} <span className="font-normal">· v{version}</span>
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  {scope && `${scopeLabels[scope]} · ${confidence === 'confirmed' ? 'Confirmado' : 'Inferido'} · `}
                  {via === 'search' ? 'Herramienta de memoria' : 'Contexto del turno'}
                  {current?.status === 'disabled' && ' · Desactivado'}
                </p>
                {text && <p className="whitespace-pre-wrap break-words">{text}</p>}
                {title && text === undefined && (
                  <p className="text-[var(--text-secondary)]">Esta versión ya no está disponible.</p>
                )}
                {origin && onOrigin && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      close();
                      onOrigin(origin.session_id, Number(origin.message_id));
                    }}
                  >
                    Abrir mensaje de origen
                  </Button>
                )}
                {current && editing?.key === consultationKey(id, version, via) ? (
                  <form
                    className="space-y-1"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (editing.text.trim() && !busy)
                        void read({
                          id,
                          version: current.version,
                          action: 'edit',
                          ...(editsNextStep(current, via)
                            ? { next_step: editing.text }
                            : memoryCorrection(current, editing.text)),
                        });
                    }}
                  >
                    <Textarea
                      aria-label={`Corregir ${current.title}`}
                      className="w-full"
                      rows={3}
                      maxLength={editsNextStep(current, via) ? 300 : 2000}
                      value={editing.text}
                      onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                    />
                    <div className="flex flex-wrap gap-1">
                      <Button type="submit" size="sm" variant="secondary" disabled={busy || !editing.text.trim()}>
                        Guardar corrección
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        Cancelar
                      </Button>
                    </div>
                  </form>
                ) : (
                  current && (
                    <div className="flex flex-wrap gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          setEditing({
                            key: consultationKey(id, version, via),
                            text:
                              current.kind === 'workstream' && editsNextStep(current, via)
                                ? current.next_step
                                : memoryText(current),
                          })
                        }
                      >
                        Corregir
                      </Button>
                      {current.status === 'active' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void read({ id, version: current.version, action: 'disable' })}
                        >
                          Desactivar
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void openMemory(id)}>
                        Abrir en Memoria
                      </Button>
                    </div>
                  )
                )}
              </li>
            ))}
          </ul>
        </DialogSurface>
      )}
    </>
  );
}
