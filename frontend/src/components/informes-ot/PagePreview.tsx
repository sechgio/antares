import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize, Minimize, Minus, Plus, RefreshCw, X } from 'lucide-react';
import { otApi, type OtRow } from '../../api/informesOtApi';
import Button from '../ui/Button';
import { SegmentedControl } from '../ui/SegmentedControl';
import { getLocalThumbnail } from '../../utils/localThumb';
import { maxZoom, useDocumentView } from './useDocumentView';
import { usePdfDetail } from './usePdfDetail';
import type { useReportPreview } from './useReportPreview';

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

type Navigation = { index: number; count: number; total?: number; go: (index: number) => void };

function ReportNavigation({ index, count, total = count, go, children }: Navigation & { children?: React.ReactNode }) {
  return (
    <div className="ot-nav" role="group" aria-label="Informes">
      <Button
        size="sm"
        variant="ghost"
        aria-label="Informe anterior"
        title="Informe anterior (←)"
        disabled={index === 0}
        onClick={() => go(index - 1)}
      >
        <ChevronLeft size={16} />
      </Button>
      <strong aria-live="polite">
        {children}
        <span className={children ? 'sr-only' : undefined}>
          Informe {index + 1} de {total}
        </span>
      </strong>
      <Button
        size="sm"
        variant="ghost"
        aria-label="Informe siguiente"
        title="Informe siguiente (→)"
        disabled={index + 1 === count}
        onClick={() => go(index + 1)}
      >
        <ChevronRight size={16} />
      </Button>
    </div>
  );
}

export function DocumentPreview({
  row,
  pages,
  pdf,
  zoom,
  close,
  retry,
  navigation,
  progress,
  live,
  error,
  children,
}: {
  row?: OtRow;
  pages?: string[];
  pdf?: Blob;
  zoom?: string;
  close?: () => void;
  retry?: () => void;
  navigation?: Navigation;
  progress?: React.ReactNode;
  live?: React.ReactNode;
  error?: string;
  children?: React.ReactNode;
}) {
  const [expanded, expand] = useState(false);
  const [screenError, setScreenError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (expanded) {
      dialog.current?.showModal();
      restoreFocus.current = true;
      setScreenError('');
      void otApi.fullscreen(true).catch((reason) => setScreenError(String(reason)));
    }
    if (restoreFocus.current) toggle.current?.focus({ preventScroll: true });
    if (expanded)
      return () => {
        void otApi.fullscreen(false).catch((reason) => setScreenError(String(reason)));
      };
  }, [expanded]);
  useEffect(() => {
    if (!expanded || !navigation || zoom) return;
    const { index, count, go } = navigation;
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const target = index + (event.key === 'ArrowLeft' ? -1 : 1);
      if (target >= 0 && target < count) go(target);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [expanded, navigation, zoom]);
  const photo = useMemo(() => (zoom ? [zoom] : undefined), [zoom]);
  const documentView = useDocumentView(expanded, zoom ? undefined : pages);
  const photoView = useDocumentView(expanded, photo);
  const { selected, choose, percent, resize, gestures } = zoom ? photoView : documentView;
  const pdfError = usePdfDetail(gestures.ref, zoom ? undefined : pdf, expanded);
  const partial = pages?.length === 1;
  const page = partial ? 3 : selected;
  const fullscreenLabel = expanded ? 'Salir de pantalla completa' : 'Pantalla completa';
  const reference = row && (
    <span title={`Fila ${row.row}`}>
      {row.values.ID ? `ID ${row.values.ID}` : `SGIO ${row.values.SGIO || '—'}`}
      <span className="sr-only"> · Fila {row.row}</span>
    </span>
  );
  const title = row ? `OT ${row.values.OT || '—'}` : zoom ? 'Foto sin asignar' : 'Vista previa en vivo';
  const content = (
    <>
      {error && <p role="alert">{error}</p>}
      {screenError && <p role="alert">{screenError}</p>}
      {pdfError && <p role="alert">{pdfError}</p>}
      <div className="ot-bar">
        <div className="ot-reference">
          {!expanded && live !== undefined && navigation ? (
            <>
              <ReportNavigation {...navigation}>
                {title}
                <span className="sr-only"> {reference} </span>
              </ReportNavigation>
              {live}
            </>
          ) : (
            <strong aria-live="polite">{title}</strong>
          )}
          {expanded && reference}
          {!zoom && progress}
        </div>
        {expanded && !zoom && navigation && (
          <div className="ot-follow">
            <ReportNavigation {...navigation} />
            {live}
          </div>
        )}
        <div className="ot-tools">
          {!zoom && pages?.length === 3 && (
            <SegmentedControl
              aria-label="Páginas del informe"
              value={String(page)}
              onChange={(value) => choose(Number(value))}
              options={['1', '2', '3'].map((value) => ({
                value,
                label: (
                  <>
                    <span className="sr-only">Página {value}</span>
                    <span aria-hidden="true">{value}</span>
                  </>
                ),
              }))}
            />
          )}
          <div className="ot-nav">
            {(pages || zoom) && (
              <div className="ot-zoom" role="group" aria-label="Zoom">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Reducir página"
                  title="Reducir página"
                  disabled={percent === 100}
                  onClick={() => resize(percent - 25)}
                >
                  <Minus size={16} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Ajustar página"
                  title="Ajustar página"
                  onClick={() => resize(100)}
                >
                  {percent}%
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Ampliar página"
                  title="Ampliar página"
                  disabled={percent === maxZoom}
                  onClick={() => resize(percent + 25)}
                >
                  <Plus size={16} />
                </Button>
              </div>
            )}
            <Button
              ref={toggle}
              size="sm"
              variant="ghost"
              aria-label={fullscreenLabel}
              title={expanded ? fullscreenLabel + ' (Esc)' : fullscreenLabel}
              onClick={() => expand(!expanded)}
            >
              {expanded ? <Minimize size={16} /> : <Maximize size={16} />}
            </Button>
            {zoom && (
              <Button
                size="sm"
                variant="ghost"
                aria-label="Cerrar foto"
                title="Cerrar foto"
                onClick={() => {
                  expand(false);
                  close?.();
                }}
              >
                <X size={16} />
              </Button>
            )}
          </div>
        </div>
      </div>
      {!zoom && partial && (
        <div className="ot-partial">
          <p role="status">
            Solo se recibió la página 3. Si acabas de actualizar Antares, reinícialo para ver las páginas 1 y 2.
          </p>
          <Button size="sm" variant="secondary" onClick={retry}>
            Volver a cargar
          </Button>
        </div>
      )}
      {photo || pages ? (
        <div
          key={zoom ? 'photo' : 'document'}
          className="ot-page ot-document"
          {...gestures}
          role="region"
          aria-label={zoom ? 'Foto original' : 'Documento A4'}
          tabIndex={0}
          aria-description={
            expanded
              ? 'Rueda para ampliar o reducir. Arrastra para desplazarte.'
              : 'Ctrl y rueda para ampliar o reducir. Arrastra para desplazarte.'
          }
        >
          {(photo ?? pages)?.map((src, index) => (
            <div className="ot-sheet" key={`${row?.row}-${index}`}>
              <div className="ot-paper">
                <img
                  draggable={false}
                  src={src}
                  alt={zoom ? 'Foto ampliada' : `Página ${partial ? 3 : index + 1} del informe`}
                  onLoad={
                    zoom
                      ? ({ currentTarget: img }) => {
                          img
                            .closest<HTMLElement>('.ot-sheet')
                            ?.style.setProperty('--ot-ratio', String(img.naturalWidth / img.naturalHeight));
                        }
                      : undefined
                  }
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        children
      )}
    </>
  );
  return expanded ? (
    <dialog
      ref={dialog}
      className="ot-fullscreen"
      aria-label="Vista previa a pantalla completa"
      onCancel={(event) => {
        event.preventDefault();
        expand(false);
      }}
    >
      {content}
    </dialog>
  ) : (
    content
  );
}

type Props = {
  sources: Parameters<typeof otApi.review>[0];
  row: OtRow;
  reports: ReturnType<typeof useReportPreview>;
  zoom: string;
  close: () => void;
  navigation?: Navigation;
};

export default function PagePreview({ sources, row, reports, zoom, close, navigation }: Props) {
  const { current, reload, ready, total, failed } = reports;
  return (
    <aside aria-label="Vista previa del informe">
      <DocumentPreview
        row={row}
        pages={current?.pages}
        pdf={current?.pdf}
        retry={reload}
        zoom={zoom}
        close={close}
        navigation={navigation}
        progress={
          total > 1 &&
          ready < total && (
            <small className="ot-preload" title="Vistas previas del lote">
              {ready} de {total} listas{failed > 0 && ` · ${failed} con error`}
            </small>
          )
        }
      >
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
              <Button size="sm" variant="secondary" onClick={reload}>
                <RefreshCw size={14} />
                Reintentar
              </Button>
            </>
          ) : (
            <p role="status">Actualizando el informe en Excel…</p>
          )}
        </div>
      </DocumentPreview>
    </aside>
  );
}
