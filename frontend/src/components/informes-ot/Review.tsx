import { useEffect, useRef, useState } from 'react';
import { systemApi } from '../../api/systemApi';
import type { OtRow } from '../../api/informesOtApi';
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

function Thumb({ path }: { path: string }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    systemApi
      .localThumbnail({ path, maxEdge: 160 })
      .then((r) => {
        if (active) setSrc(r.dataUrl);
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
  rows: OtRow[];
  files: string[];
  update: (rows: OtRow[]) => void;
  marked: number[];
  mark: (a: number[]) => void;
  preview: (r: OtRow) => void;
  busy: boolean;
  image: string;
};
export default function Review({ rows, files, update, marked, mark, preview, busy, image }: Props) {
  const [filter, setFilter] = useState('Todos');
  const [start, from] = useState('');
  const [end, to] = useState('');
  const [nis, setNis] = useState<Record<number, string>>({});
  const [zoom, setZoom] = useState('');
  const [error, setError] = useState('');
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
  function move(target: number, before?: number) {
    const source = dragged.current;
    dragged.current = null;
    if (!source || source.id === before || busy) return;
    update(
      rows.map((r) => {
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
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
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
              move(row, id);
            }}
            data-extra={row > 0 && i >= 3}
          >
            <button
              type="button"
              title={files[id]}
              onClick={() =>
                systemApi
                  .localImageDataUrl({ path: files[id] })
                  .then((r) => setZoom(r.dataUrl))
                  .catch((e) => setError(String(e)))
              }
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
        {!photos.length ? 'Soltar aquí' : null}
      </div>
    );
  }
  return (
    <>
      <div className="ot-fields">
        <Choice
          title="Estado"
          values={Object.fromEntries([...statuses].map((v) => [v, v]))}
          value={filter}
          change={setFilter}
        />
        <label>
          Inicio del lote
          <input type="date" value={start} onChange={(e) => from(e.target.value)} />
        </label>
        <label>
          Fin del lote
          <input type="date" value={end} onChange={(e) => to(e.target.value)} />
        </label>
        <span>
          {rows.length} OT · {marked.length} marcadas
        </span>
      </div>
      <p>
        Arrastra las fotos entre filas o suéltalas sobre otra para ordenar. Se exportan las tres primeras. Amplía una
        foto y escribe el NIS de su marca para compararlo.
      </p>
      {error && <p role="alert">{error}</p>}
      <details open={free.length > 0}>
        <summary>Sin asignar ({free.length})</summary>
        {strip(free, 0)}
      </details>
      <div className="ot-review">
        <div className="ot-scroll">
          <table>
            <thead>
              <tr>
                {['OT', 'SGIO / NIS', 'Fotos', 'Estado', 'Datos'].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows
                .filter((r) => filter === 'Todos' || notes(r).includes(filter))
                .map((r) => (
                  <tr key={r.row}>
                    <td>
                      <label>
                        <input
                          type="checkbox"
                          checked={marked.includes(r.row)}
                          onChange={(e) =>
                            mark(e.target.checked ? [...marked, r.row] : marked.filter((x) => x !== r.row))
                          }
                        />
                        {r.values.OT || '—'}
                      </label>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          setZoom('');
                          preview(r);
                        }}
                      >
                        Página 3
                      </Button>
                    </td>
                    <td>
                      {r.values.SGIO}
                      <br />
                      {r.values.NIS}
                      <br />
                      {r.values.Fecha}
                    </td>
                    <td>{strip(r.photos, r.row)}</td>
                    <td>
                      {notes(r).map((n) => (
                        <div key={n} className={n === 'OK' ? '' : 'ot-note'}>
                          {n}
                        </div>
                      ))}
                      {r.missing.join(', ')}
                    </td>
                    <td>
                      <details>
                        <summary>{r.values.Dirección || 'Ver datos'}</summary>
                        {Object.entries(r.values).map(([key, v]) => (
                          <div key={key}>
                            {key} · {v || '—'}
                          </div>
                        ))}
                      </details>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {(zoom || image) && (
          <aside>
            <img src={zoom || image} alt={zoom ? 'Foto ampliada' : 'Página 3 del informe'} />
            {zoom && (
              <Button variant="secondary" onClick={() => setZoom('')}>
                Cerrar foto
              </Button>
            )}
          </aside>
        )}
      </div>
    </>
  );
}
