import { useEffect, useRef, useState } from 'react';
import { FileText, RefreshCw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { otApi, type OtRow } from '../../api/informesOtApi';
import Button from '../ui/Button';
import { getLocalThumbnail } from '../../utils/localThumb';

export function Thumb({ path }: { path: string }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    getLocalThumbnail(path, 240)
      .then((r) => {
        if (!active) return;
        if (r) setSrc(r);
        else setError('No se pudo cargar la miniatura. Pulsa para ver la foto.');
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [path]);
  return src ? (
    <img draggable={false} src={src} alt={path.split(/[\\/]/).pop()} />
  ) : (
    <span title={error}>{error ? 'Error' : '…'}</span>
  );
}

type Props = {
  sources: Parameters<typeof otApi.review>[0];
  row: OtRow;
  visible: boolean;
  zoom: string;
  close: () => void;
};

export default function PagePreview({ sources, row, visible, zoom, close }: Props) {
  const [result, setResult] = useState<{ key: string; image?: string; error?: string }>();
  const [large, enlarge] = useState(false);
  const pending = useRef(Promise.resolve());
  const key = JSON.stringify([row.row, row.revision, row.photos.slice(0, 3)]);
  const current = result?.key === key ? result : undefined;
  useEffect(() => {
    if (!visible || current || zoom) return;
    let active = true;
    const timer = window.setTimeout(() => {
      pending.current = pending.current.then(async () => {
        if (!active) return;
        try {
          const { image } = await otApi.preview({
            ...sources,
            items: [{ row: row.row, revision: row.revision, photos: row.photos.slice(0, 3) }],
          });
          if (active) setResult({ key, image });
        } catch (error) {
          if (active) setResult({ key, error: String(error) });
        }
      });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key, row, sources, visible, current, zoom]);
  const image = zoom || current?.image;
  return (
    <aside aria-label="Vista previa del informe">
      <div className="ot-bar">
        <strong>
          <FileText size={16} /> {zoom ? 'Foto ampliada' : 'Página 3'} · OT {row.values.OT || '—'}
        </strong>
        {zoom ? (
          <Button size="sm" variant="ghost" aria-label="Cerrar foto" onClick={close}>
            <X size={16} />
          </Button>
        ) : (
          image && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={large ? 'Ajustar página' : 'Ampliar página'}
              onClick={() => enlarge(!large)}
            >
              {large ? <ZoomOut size={16} /> : <ZoomIn size={16} />}
            </Button>
          )
        )}
      </div>
      {image ? (
        <div className="ot-page" data-large={large && !zoom}>
          <img src={image} alt={zoom ? 'Foto ampliada' : 'Página 3 del informe'} />
        </div>
      ) : (
        <div className="ot-loading">
          <div className="ot-contact">
            {row.photos.slice(0, 3).map((id) => (
              <Thumb key={id} path={sources.files[id]} />
            ))}
          </div>
          {!row.photos.length && <strong>Sin registro fotográfico</strong>}
          {current?.error ? (
            <>
              <p role="alert">{current.error}</p>
              <Button size="sm" variant="secondary" onClick={() => setResult(undefined)}>
                <RefreshCw size={14} />
                Reintentar
              </Button>
            </>
          ) : (
            <p role="status">Actualizando página 3 en Excel…</p>
          )}
        </div>
      )}
    </aside>
  );
}
