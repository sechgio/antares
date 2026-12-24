import { useRef, useState } from 'react';
import { systemApi } from '../../api/systemApi';
import type { OtInputs, OtRow } from '../../api/informesOtApi';
import PagePreview, { DocumentPreview, Thumb } from './PagePreview';
import { useReportPreview } from './useReportPreview';
import { ChevronDown, ChevronLeft, ChevronRight, ImagePlus, Search, SlidersHorizontal, Undo2 } from 'lucide-react';
import Button from '../ui/Button';
import DatePicker from '../ui/DatePicker';
import { SegmentedControl } from '../ui/SegmentedControl';
import ThemedSelect from '../ui/ThemedSelect';

export function Choice({
  title,
  values,
  value,
  change,
  segmented,
}: {
  title: string;
  values: Record<string, string>;
  value: string;
  change: (s: string) => void;
  segmented?: boolean;
}) {
  const options = Object.entries(values).map(([value, label]) => ({ value, label }));
  return (
    <div>
      {title}
      {segmented ? (
        <SegmentedControl aria-label={title} value={value} onChange={change} options={options} />
      ) : (
        <ThemedSelect aria-label={title} value={value} onChange={change} options={options} />
      )}
    </div>
  );
}

type Props = {
  rows: OtRow[];
  sources: OtInputs;
  children: (controls: React.ReactNode, preview: React.ReactNode) => React.ReactNode;
  update: (rows: OtRow[]) => void;
  marked: number[];
  mark: (a: number[]) => void;
  busy: boolean;
};

function revealOrder(node: HTMLDivElement | null) {
  const list = node?.parentElement;
  if (!node || !list) return;
  const header = list.firstElementChild?.clientHeight ?? 0;
  const bottom = node.offsetTop + node.offsetHeight;
  if (node.offsetTop < list.scrollTop + header) list.scrollTop = node.offsetTop - header;
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
}

export default function Review({ rows, sources, update, marked, mark, children, busy }: Props) {
  const { files } = sources;
  const [selected, select] = useState(rows[0]?.row ?? 0);
  const [search, find] = useState('');
  const [previous, remember] = useState<{ rows: OtRow[]; selected: number }>();
  const [filtersOpen, toggleFilters] = useState(false);
  const [organizing, organize] = useState(false);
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
    if (files.length && n !== 3) warnings.push(!n ? 'Sin fotos' : n < 3 ? 'Faltan fotos' : 'Más de 3 fotos');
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
        [r.values.ID, r.values.OT, r.values.SGIO, r.values.NIS, r.values.Dirección].some((value) =>
          value?.toLocaleLowerCase('es').includes(query),
        )),
  );
  const index = Math.max(
    0,
    matching.findIndex((r) => r.row === selected),
  );
  const active = matching[index];
  const markedRows = new Set(marked);
  const markedVisible = organizing ? matching.filter((r) => markedRows.has(r.row)).length : 0;
  const hasId = organizing && matching.some((r) => r.values.ID);
  function setMarked(row: number, checked: boolean) {
    mark(checked ? [...marked, row] : marked.filter((id) => id !== row));
  }
  const reports = useReportPreview(sources, rows, active, busy, matching[index + 1], matching[index - 1]);
  const filtered = filter !== 'Todos' || !!start || !!end;
  const warnings = active ? notes(active).filter((note) => note !== 'OK') : [];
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
              aria-label={'Ampliar foto ' + (i + 1)}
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
            {organizing && (
              <input
                aria-label={'NIS de foto ' + (i + 1)}
                placeholder="NIS foto"
                value={nis[id] || ''}
                onChange={(e) => setNis({ ...nis, [id]: e.target.value })}
              />
            )}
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
  const controls = rows.length > 0 && (
    <section className="ot-controls">
      <header>
        <h2>Órdenes de trabajo</h2>
        {matching.length !== rows.length && (
          <small>
            {matching.length} de {rows.length} OT
          </small>
        )}
      </header>
      <div className="ot-search">
        <label>
          <Search size={15} />
          <input
            aria-label="Buscar OT"
            type="search"
            placeholder="Buscar OT, ID o dirección"
            title="Buscar por OT, ID, SGIO, NIS o dirección"
            value={search}
            onChange={(e) => {
              find(e.target.value);
              show(selected);
            }}
          />
        </label>
        <Button
          variant="ghost"
          size="none"
          aria-label="Filtros"
          title="Filtros"
          aria-expanded={filtersOpen}
          data-active={filtered}
          onClick={() => toggleFilters(!filtersOpen)}
        >
          <SlidersHorizontal size={16} />
        </Button>
      </div>
      {filtersOpen && (
        <div className="ot-fields">
          <Choice
            title="Estado"
            values={Object.fromEntries([...statuses].map((v) => [v, v]))}
            value={filter}
            change={(s) => {
              setFilter(s);
              show(selected);
            }}
          />
          <div className="ot-range">
            <DatePicker label="Inicio del lote" value={start} onChange={from} placeholder="dd/mm/aaaa" size="sm" />
            <DatePicker label="Fin del lote" value={end} onChange={to} placeholder="dd/mm/aaaa" size="sm" />
          </div>
        </div>
      )}
      {active ? (
        <>
          <div className="ot-nav">
            <label>
              <input
                type="checkbox"
                aria-label={'Marcar OT ' + active.values.OT}
                checked={markedRows.has(active.row)}
                onChange={(e) => setMarked(active.row, e.target.checked)}
              />
              OT {active.values.OT || '—'}
            </label>
            <div className="ot-position">
              <Button
                variant="ghost"
                size="sm"
                aria-label="OT anterior"
                disabled={!index}
                onClick={() => show(matching[index - 1].row)}
              >
                <ChevronLeft size={16} />
              </Button>

              <span aria-live="polite">
                {index + 1} / {matching.length}
              </span>
              <Button
                variant="ghost"
                size="sm"
                aria-label="OT siguiente"
                disabled={index + 1 === matching.length}
                onClick={() => show(matching[index + 1].row)}
              >
                <ChevronRight size={16} />
              </Button>
            </div>
          </div>
          <details className="ot-metadata">
            <summary>
              <span>
                {'ID' in active.values && `ID ${active.values.ID || '—'} · `}SGIO {active.values.SGIO || '—'} · NIS{' '}
                {active.values.NIS || '—'}
              </span>
              <ChevronDown size={14} />
            </summary>
            {Object.entries(active.values).map(([key, value]) => (
              <div key={key}>
                {key} · {value || '—'}
              </div>
            ))}
            {!!active.missing.length && <p>Campos vacíos · {active.missing.join(', ')}</p>}
          </details>
          {!!warnings.length && (
            <div className="ot-notes">
              {warnings.map((note) => (
                <span key={note}>{note}</span>
              ))}
            </div>
          )}
          {!!files.length &&
            (active.photos.length > 0 || organizing || free.length > 0) &&
            strip(active.photos, active.row)}
          {previous && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                update(previous.rows);
                remember(undefined);
                show(previous.selected);
              }}
            >
              <Undo2 size={14} /> Deshacer movimiento
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="ot-organize"
            aria-expanded={organizing}
            onClick={() => organize(!organizing)}
          >
            <span>{files.length ? 'Organizar fotos y órdenes' : 'Seleccionar órdenes'}</span>
            {marked.length > 0 && (
              <small>
                {marked.length} {marked.length === 1 ? 'marcada' : 'marcadas'}
              </small>
            )}
            <ChevronDown size={14} />
          </Button>
          {organizing && (
            <div className="ot-order-list">
              {!!files.length && <p>Arrastra fotos a otra OT. Se exportan las 3 primeras.</p>}
              <div className="ot-targets">
                <div className="ot-order-head">
                  <label title="Marcar todas las OT visibles">
                    <input
                      type="checkbox"
                      aria-label="Marcar todas las OT visibles"
                      checked={markedVisible === matching.length}
                      ref={(el) => {
                        if (el) el.indeterminate = markedVisible > 0 && markedVisible < matching.length;
                      }}
                      onChange={(e) => {
                        const ids = new Set(matching.map((r) => r.row));
                        mark(
                          e.target.checked ? [...new Set([...marked, ...ids])] : marked.filter((id) => !ids.has(id)),
                        );
                      }}
                    />
                  </label>
                  <span>OT</span>
                  <span>{hasId ? 'ID' : 'SGIO'}</span>
                  <span>Fila</span>
                </div>
                {matching.map(({ row, values }) => {
                  const current = active.row === row;
                  const reference = values.ID ? 'ID ' + values.ID : 'SGIO ' + (values.SGIO || '—');
                  const name = `OT ${values.OT || '—'} · ${reference} · Fila ${row}`;
                  return (
                    <div
                      key={row}
                      className="ot-order-row"
                      ref={current ? revealOrder : undefined}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragged.current) e.currentTarget.dataset.over = 'true';
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          delete e.currentTarget.dataset.over;
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        delete e.currentTarget.dataset.over;
                        move(row);
                      }}
                    >
                      <label>
                        <input
                          type="checkbox"
                          aria-label={'Marcar ' + name}
                          checked={markedRows.has(row)}
                          onChange={(e) => setMarked(row, e.target.checked)}
                        />
                      </label>
                      <Button
                        variant="none"
                        size="none"
                        aria-label={name}
                        aria-current={current}
                        onClick={() => show(row)}
                      >
                        <span>{values.OT || '—'}</span>
                        <span>{hasId ? values.ID || reference : values.SGIO || '—'}</span>
                        <span>{row}</span>
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      ) : (
        <div>
          <p>No hay OT con esos filtros.</p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              find('');
              setFilter('Todos');
              from('');
              to('');
              show(selected);
            }}
          >
            Limpiar filtros
          </Button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {free.length > 0 && (
        <details className="ot-free" open>
          <summary>Sin asignar ({free.length})</summary>
          {strip(free, 0)}
        </details>
      )}
    </section>
  );
  const preview =
    zoom?.row === 0 ? (
      <aside aria-label="Foto sin asignar">
        <DocumentPreview zoom={zoom.src} close={() => show(selected)} />
      </aside>
    ) : (
      active && (
        <PagePreview
          row={active}
          reports={reports}
          navigation={{ index, count: matching.length, go: (i) => show(matching[i].row) }}
          sources={sources}
          zoom={zoom?.row === active.row ? zoom.src : ''}
          close={() => show(active.row)}
        />
      )
    );
  return children(controls, preview);
}
