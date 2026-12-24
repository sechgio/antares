import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { onNotify } from '../../api/core';
import type { OtRow } from '../../api/informesOtApi';
import { safeBase64ToBytes } from '../formatos/base64';
import Button from '../ui/Button';
import { DocumentPreview } from './PagePreview';
import { previewPdf } from './usePdfDetail';

type Frame = { row: OtRow; pages: string[]; pdf?: Blob };
type Props = { job: string; rows: OtRow[]; total: number; enabled: boolean; manual: boolean };

function readPages(data: unknown) {
  if (!Array.isArray(data) || data.length !== 3) throw new Error('No se recibieron las tres páginas.');
  return data.map((src: unknown) => {
    const prefix = 'data:image/jpeg;base64,';
    if (typeof src !== 'string' || !src.startsWith(prefix)) throw new Error('Página no válida.');
    return new Blob([safeBase64ToBytes(src.slice(prefix.length))], { type: 'image/jpeg' });
  });
}

export default function LivePreview({ job, rows, total, enabled, manual }: Props) {
  const [frames, setFrames] = useState<Frame[]>([]);
  const [position, setPosition] = useState<number | null>(manual ? 0 : null);
  const [error, setError] = useState('');
  const urls = useRef(new Set<string>());
  const index = position ?? frames.length - 1;
  const frame = frames[index];
  useEffect(() => {
    const batch = urls.current;
    return () => {
      for (const url of batch) URL.revokeObjectURL(url);
      batch.clear();
    };
  }, []);
  useEffect(() => {
    if (!job || !enabled) return;
    const byRow = new Map(rows.map((row) => [row.row, row]));
    return onNotify((method, data) => {
      if (method !== `job.${job}.preview`) return;
      const event = data as { row?: number; pages?: unknown; pdf_base64?: string; error?: string };
      const row = event?.row === undefined ? undefined : byRow.get(event.row);
      try {
        if (event?.error) throw new Error(event.error);
        if (!row) throw new Error('Fila desconocida.');
        const pdf = previewPdf(event.pdf_base64);
        const pages = readPages(event.pages).map((blob) => {
          const url = URL.createObjectURL(blob);
          urls.current.add(url);
          return url;
        });
        setFrames((previous) => [...previous, { row, pages, pdf }]);
        setError('');
      } catch (e) {
        setError(`No se pudo mostrar la vista previa${row ? ' de la fila ' + row.row : ''}. ${String(e)}`);
      }
    });
  }, [job, rows, enabled]);
  if (!enabled) return null;
  const action = position === null ? 'Pausar vista' : 'Reanudar';
  return (
    <aside className="ot-live" aria-label="Vista previa en vivo">
      <DocumentPreview
        row={frame?.row}
        pages={frame?.pages}
        pdf={frame?.pdf}
        error={error}
        navigation={frame && { index, count: frames.length, total: job ? total : frames.length, go: setPosition }}
        live={
          job && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={action}
              title={action}
              onClick={() => setPosition(position === null ? index : null)}
            >
              {position === null ? <Pause size={14} /> : <Play size={14} />}
            </Button>
          )
        }
      >
        {!error && (
          <div className="ot-loading" role="status">
            {job ? 'Esperando el primer informe de Excel…' : 'No hay informes disponibles para la vista previa.'}
          </div>
        )}
      </DocumentPreview>
    </aside>
  );
}
