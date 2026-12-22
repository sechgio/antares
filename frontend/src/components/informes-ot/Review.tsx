import { useRef, useState } from 'react';
import { systemApi } from '../../api/systemApi';
import type { OtRow } from '../../api/informesOtApi';
import PagePreview, { Thumb } from './PagePreview';
import { CheckCircle2, CircleAlert, ImagePlus, Search, Undo2 } from 'lucide-react';
import Button from '../ui/Button';
import ThemedSelect from '../ui/ThemedSelect';

export function Choice({
  title,
  values,
  value,
  change,
}: {
  title: string;
  values: Record<string, string>;
  value: string;
  change: (s: string) => void;
}) {
  return (
    <div>
      {title}
      <ThemedSelect
        aria-label={title}
        value={value}
        onChange={change}
        options={Object.entries(values).map(([v, label]) => ({ value: v, label }))}
      />
    </div>
  );
}

type Props = {
  rows: OtRow[];
  sources: { template: string; cuadro: string; files: string[] };
  visible: boolean;
  update: (rows: OtRow[]) => void;
  marked: number[];
  mark: (a: number[]) => void;
  busy: boolean;
};
export default function Review({ rows, sources, update, marked, mark, visible, busy }: Props) {
  const { files } = sources;
  const [selected, select] = useState(rows[0].row);
  const [search, find] = useState('');
  const [previous, remember] = useState<{ rows: OtRow[]; selected: number }>();
  const [filter, setFilter] = useState('Todos');
  const [start, from] = useState('');
  const [end, to] = useState('');
  const [nis, setNis] = useState<Record<number, string>>({});
  const [zoom, setZoom] = useState<{ row: number; src: string }>();
  const [error, setError] = useState('');
  const request = useRef(0);
  function show(row: number) {
    request.current++;
    setZoom(undefined);
    setError('');
    select(row);
  }
  const dragged = useRef<{ id: number; row: number } | null>(null);
  function notes(r: OtRow) {
    const warnings = [...r.notes];
    const n = r.photos.length;
    if (n !== 3) warnings.push(!n ? 'Sin fotos' : n < 3 ? 'Faltan fotos' : 'Más de 3 fotos');
    if (r.photos.some((i) => nis[i] && nis[i] !== r.values.NIS)) warnings.push('NIS no coincide');
    if (r.iso && ((start && r.iso < start) || (end && r.iso > end))) warnings.push('Fecha fuera del lote');
    return warnings.length ? warnings : ['OK'];
  }
  const statuses = new Set(['Todos', 'OK', filter, ...rows.flatMap(notes)]);
  const used = new Set(rows.flatMap((r) => r.photos));
  const free = files.map((_, i) => i).filter((i) => !used.has(i));
  const query = search.trim().toLocaleLowerCase('es');
  const matching = rows.filter(
    (r) =>
      (filter === 'Todos' || notes(r).includes(filter)) &&
      (!query ||
        [r.values.OT, r.values.SGIO, r.values.NIS, r.values.Dirección].some((value) =>
          value?.toLocaleLowerCase('es').includes(query),
        )),
  );
  const active = matching.find((r) => r.row === selected) || matching[0];
  const ready = rows.filter((r) => notes(r)[0] === 'OK').length;
  function move(target: number, before?: number) {
    const source = dragged.current;
    dragged.current = null;
    if (!source || source.id === before || busy) return;
    remember({ rows, selected: active?.row || selected });
    show(target || source.row);
    update(
      rows.map((r) => {
        if (r.row !== target && r.row !== source.row) return r;
        const photos = r.photos.filter((id) => !(id === source.id && (r.row === source.row || r.row === target)));
        if (r.row === target) {
          const placement = source.row === target ? r.photos : photos;
          photos.splice(before === undefined ? photos.length : placement.indexOf(before), 0, source.id);
        }
        return { ...r, photos };
      }),
    );
  }
  function strip(photos: number[], row: number) {
    return (
      <div
        className="ot-strip"
        onDragOver={(e) => {
          e.preventDefault();
          if (dragged.current) e.currentTarget.dataset.over = 'true';
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) delete e.currentTarget.dataset.over;
        }}
        onDrop={(e) => {
          e.preventDefault();
          delete e.currentTarget.dataset.over;
          move(row);
        }}
      >
        {photos.map((id, i) => (
          <div
            key={id}
            draggable
            onDragStart={() => {
              dragged.current = { id, row };
            }}
            onDragEnd={() => {
              dragged.current = null;
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (e.currentTarget.parentElement) delete e.currentTarget.parentElement.dataset.over;
              move(row, id);
            }}
            data-extra={row > 0 && i >= 3}
          >
            <button
              type="button"
              title={files[id]}
              onClick={async () => {
                show(row || active?.row || selected);
                const token = request.current;
                try {
                  const { dataUrl } = await systemApi.localImageDataUrl({ path: files[id] });
                  if (token === request.current) setZoom({ row, src: dataUrl });
                } catch (e) {
                  if (token === request.current) setError(String(e));
                }
              }}
            >
              <Thumb path={files[id]} />
            </button>
            <input
              aria-label={'NIS de foto ' + (i + 1)}
              placeholder="NIS foto"
              value={nis[id] || ''}
              onChange={(e) => setNis({ ...nis, [id]: e.target.value })}
            />
          </div>
        ))}
        {!photos.length && (
          <span className="ot-empty">
            <ImagePlus size={16} /> Soltar aquí
          </span>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="ot-fields">
        <label className="ot-search">
          Buscar OT
          <span>
            <Search size={16} />
            <input
              type="search"
              placeholder="OT, SGIO, NIS o dirección"
              value={search}
              onChange={(e) => {
                find(e.target.value);
                show(selected);
              }}
            />
          </span>
        </label>
        <Choice
          title="Estado"
          values={Object.fromEntries([...statuses].map((v) => [v, v]))}
          value={filter}
          change={(s) => {
            setFilter(s);
            show(selected);
          }}
        />
        <label>
          Inicio del lote
          <input type="date" value={start} onChange={(e) => from(e.target.value)} />
        </label>
        <label>
          Fin del lote
          <input type="date" value={end} onChange={(e) => to(e.target.value)} />
        </label>
        <div className="ot-counts" aria-live="polite">
          <span>
            <CheckCircle2 className="ot-ready" size={15} /> {ready} sin observaciones
          </span>
          <span>
            <CircleAlert size={15} /> {rows.length - ready} por revisar
          </span>
        </div>
      </div>
      <div className="ot-tools">
        <div className="ot-info">
          <strong>
            {matching.length} de {rows.length} OT
          </strong>
          <span>{marked.length} marcadas</span>
          {previous && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                update(previous.rows);
                remember(undefined);
                show(previous.selected);
              }}
            >
              <Undo2 size={14} />
              Deshacer movimiento
            </Button>
          )}
        </div>
        <p>Arrastra para ordenar o reasignar. Se exportan las tres primeras fotos.</p>
      </div>
      {error && <p role="alert">{error}</p>}
      <details className="ot-free" open={free.length > 0}>
        <summary>Sin asignar ({free.length})</summary>
        {strip(free, 0)}
      </details>
      <div className="ot-review">
        <div className="ot-scroll">
          <table>
            <thead>
              <tr>
                <th>
                  <label>
                    <input
                      type="checkbox"
                      aria-label="Marcar todas las OT visibles"
                      disabled={!matching.length}
                      checked={!!matching.length && matching.every((r) => marked.includes(r.row))}
                      onChange={(e) => {
                        const ids = matching.map((r) => r.row);
                        mark(
                          e.target.checked
                            ? [...new Set([...marked, ...ids])]
                            : marked.filter((id) => !ids.includes(id)),
                        );
                      }}
                    />
                    OT
                  </label>
                </th>
                <th>SGIO / NIS</th>
                <th>Registro fotográfico</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {matching.map((r) => (
                <tr
                  key={r.row}
                  data-active={active?.row === r.row}
                  onClick={(e) => {
                    if (!(e.target as Element).closest('input,button,summary,label')) show(r.row);
                  }}
                >
                  <td>
                    <label>
                      <input
                        type="checkbox"
                        aria-label={'Marcar OT ' + r.values.OT}
                        checked={marked.includes(r.row)}
                        onChange={(e) =>
                          mark(e.target.checked ? [...marked, r.row] : marked.filter((x) => x !== r.row))
                        }
                      />
                      <strong>{r.values.OT || '—'}</strong>
                    </label>
                    <button
                      type="button"
                      className="ot-link"
                      aria-pressed={active?.row === r.row}
                      onClick={() => show(r.row)}
                    >
                      Página 3
                    </button>
                  </td>
                  <td>
                    <strong>{r.values.SGIO || '—'}</strong>
                    <div>{r.values.NIS || '—'}</div>
                    <small>{r.values.Fecha}</small>
                    <details>
                      <summary>{r.values.Dirección || 'Ver datos'}</summary>
                      {Object.entries(r.values).map(([key, v]) => (
                        <div key={key}>
                          {key} · {v || '—'}
                        </div>
                      ))}
                    </details>
                  </td>
                  <td>{strip(r.photos, r.row)}</td>
                  <td>
                    {notes(r).map((n) => (
                      <div key={n} className={n === 'OK' ? 'ot-ready' : 'ot-note'}>
                        {n === 'OK' ? <CheckCircle2 size={14} /> : <CircleAlert size={14} />}
                        {n}
                      </div>
                    ))}
                    <small>{r.missing.join(', ')}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!matching.length && (
            <div className="ot-loading">
              <p>No hay OT que coincidan con la búsqueda y el estado.</p>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  find('');
                  setFilter('Todos');
                }}
              >
                Limpiar filtros
              </Button>
            </div>
          )}
        </div>
        {zoom?.row === 0 ? (
          <aside aria-label="Foto sin asignar">
            <div className="ot-bar">
              <strong>Foto sin asignar</strong>
              <Button size="sm" variant="ghost" onClick={() => show(selected)}>
                Cerrar foto
              </Button>
            </div>
            <div className="ot-page">
              <img src={zoom.src} alt="Foto ampliada" />
            </div>
          </aside>
        ) : (
          active && (
            <PagePreview
              row={active}
              sources={sources}
              visible={visible}
              zoom={zoom?.row === active.row ? zoom.src : ''}
              close={() => show(active.row)}
            />
          )
        )}
      </div>
    </>
  );
}
