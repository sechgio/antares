import { useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import { api, type AgentPolicyPreviewRow } from '../../api';
import type { AgentPermissionMode } from '../../api/agentApi';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';

type Mode = { value: AgentPermissionMode; label: string };
type Preview = 'loading' | 'unavailable' | 'error' | AgentPolicyPreviewRow[][];

const DECISIONS = {
  allow: 'Permite',
  ask: 'Pregunta',
  block: 'Bloquea',
} satisfies Record<AgentPolicyPreviewRow['decision'], string>;

export default function AutonomyMap({
  open,
  modes,
  onClose,
}: {
  open: boolean;
  modes: readonly Mode[];
  onClose: () => void;
}) {
  const id = useId();
  const [preview, setPreview] = useState<Preview>('loading');

  useEffect(() => {
    if (!open) return;
    let active = true;
    void Promise.all(modes.map(({ value }) => api.agentPolicyPreview(value))).then(
      (columns) => {
        if (active) setPreview(columns.every((column) => column !== null) ? columns : 'unavailable');
      },
      () => {
        if (active) setPreview('error');
      },
    );
    return () => {
      active = false;
    };
  }, [modes, open]);

  if (!open) return null;
  return (
    <DialogSurface labelledBy={id} onClose={onClose} portal className="max-h-[90vh] max-w-[44rem] overflow-auto p-5">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id={id} className="text-lg font-semibold">
          Qué permite cada modo
        </h2>
        <Button variant="ghost" size="none" className="size-8" aria-label="Cerrar mapa de permisos" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </Button>
      </div>
      {preview === 'loading' && <p role="status">Cargando permisos…</p>}
      {preview === 'unavailable' && <p role="status">El mapa de permisos no está disponible en esta versión.</p>}
      {preview === 'error' && <p role="status">No se pudo cargar el mapa de permisos.</p>}
      {Array.isArray(preview) && (
        <>
          <p className="mb-3 text-sm text-[var(--text-muted)]">
            Ejemplos para herramientas habilitadas. Las reglas y los permisos concedidos pueden cambiar el resultado.
          </p>
          <div
            role="region"
            aria-label="Comparación de modos"
            tabIndex={0}
            className="custom-scrollbar max-h-[60vh] overflow-auto rounded-lg border border-[var(--border-subtle)]"
          >
            <table aria-labelledby={id} className="w-full border-collapse text-sm">
              <thead className="sticky top-0 bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                <tr>
                  <th scope="col" className="px-3 py-2 text-left">
                    Acción
                  </th>
                  {modes.map(({ value, label }) => (
                    <th key={value} scope="col" className="px-3 py-2 text-center">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview[0]?.map((row) => (
                  <tr key={row.action} className="border-t border-[var(--border-subtle)]">
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      {row.label}{' '}
                      {row.ruleLabel && <span className="block text-xs font-normal">{row.ruleLabel}</span>}
                      {preview.every(column => column.some(item => item.action === row.action && item.alwaysAsk)) && (
                        <span className="block text-xs font-normal text-[var(--text-muted)]">Siempre pregunta</span>
                      )}
                    </th>
                    {modes.map(({ value }, index) => {
                      const decision = preview[index]?.find(({ action }) => action === row.action)?.decision;
                      return (
                        <td key={value} className="px-3 py-2 text-center">
                          {decision ? DECISIONS[decision] : '—'}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </DialogSurface>
  );
}
