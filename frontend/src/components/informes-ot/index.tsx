import { useEffect, useState } from 'react';
import { FileSpreadsheet, FolderOpen, ArrowRight, Check, FolderInput, Images } from 'lucide-react';
import { otApi, type OtRow, type OtStatus } from '../../api/informesOtApi';
import { systemApi } from '../../api/systemApi';
import Button from '../ui/Button';
import Review, { Choice } from './Review';
import { inputs, type Slot } from './inputs';
import './ot.css';
import './review.css';

const slots = { template: 'Plantilla del informe', cuadro: 'Cuadro de ejecución', photos: 'Carpeta de fotos' };
const steps = ['Cargar', 'Revisar', 'Exportar'];
const key = 'informes-ot.last.';
function payload(rows: OtRow[]) {
  return rows.map(({ row, photos, revision }) => ({ row, photos, revision }));
}

export default function InformesOT() {
  const [step, setStep] = useState(0);
  const [sources, setSources] = useState({ template: '', cuadro: '', files: [] as string[] });
  const [rows, setRows] = useState<OtRow[]>([]);
  const [marked, mark] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [format, setFormat] = useState('both');
  const [mode, setMode] = useState('individual');
  const [scope, setScope] = useState('all');
  const [range, setRange] = useState(['', '']);
  const [zip, setZip] = useState('folder');
  const [limit, setLimit] = useState('24');
  const [job, setJob] = useState('');
  const [status, setStatus] = useState<OtStatus>();
  const [cancel, setCancel] = useState(false);
  const selected = rows.filter((r) => {
    if (scope === 'all') return true;
    if (scope === 'marked') return marked.includes(r.row);
    const value = scope === 'date' ? r.iso : r.values.OT;
    const compare = (other: string) => value.localeCompare(other, 'es', { numeric: true });
    return value && (!range[0] || compare(range[0]) >= 0) && (!range[1] || compare(range[1]) <= 0);
  });
  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function load(slot: Slot, drop?: DataTransfer) {
    void act(async () => {
      const result = await inputs(slot, drop);
      if (!result) return;
      localStorage.setItem(key + slot, result.label);
      setSources((old) => ({ ...old, ...(slot === 'photos' ? { files: result.paths } : { [slot]: result.paths[0] }) }));
      setRows([]);
      mark([]);
      setStatus(undefined);
    });
  }
  async function review() {
    if (!rows.length) {
      const data = await otApi.review(sources);
      if (!data.rows.length) throw new Error('El cuadro no contiene filas visibles con datos.');
      setRows(data.rows);
    }
    setStep(1);
  }
  async function generate() {
    const output_folder = (await systemApi.dialogDest()).paths[0];
    if (!output_folder) return;
    const result = await otApi.start({
      ...sources,
      items: payload(selected),
      output_folder,
      format,
      mode,
      zip: zip === 'zip',
      limit: zip === 'zip' ? Number(limit) : 24,
    });
    if (!result.started) throw new Error('No se pudo iniciar el lote. Espera a que termine otro trabajo.');
    setStatus(undefined);
    setJob(result.job_id);
    setCancel(false);
  }
  useEffect(() => {
    if (!job) return;
    let active = true;
    let timer: number;
    async function poll() {
      try {
        const next = await otApi.status(job);
        if (!active) return;
        if (!next.id) throw new Error('No se encontró el lote.');
        setStatus(next);
        if (next.running) timer = window.setTimeout(poll, 400);
        else setJob('');
      } catch (e) {
        if (active) {
          setError(String(e));
          setJob('');
        }
      }
    }
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [job]);
  const locked = busy || !!job;
  return (
    <main className="ot" data-step={step}>
      <header>
        <div>
          <p>Consorcio Sol / SEDAPAL</p>
          <h1>Informes OT – Máquina de balde</h1>
        </div>
        <ol aria-label="Pasos del informe">
          {steps.map((s, i) => (
            <li key={s} data-done={step > i} aria-current={step === i ? 'step' : undefined}>
              <span>{step > i ? <Check size={15} /> : i + 1}</span>
              {s}
            </li>
          ))}
        </ol>
      </header>
      {error && <p role="alert">{error}</p>}
      {step === 0 && (
        <section>
          <h2>Archivos del lote</h2>
          <p>Arrastra los archivos a su fila o selecciónalos desde tu equipo.</p>
          {(Object.keys(slots) as Slot[]).map((slot) => {
            const current = slot === 'photos' ? sources.files.length : sources[slot];
            const last = localStorage.getItem(key + slot);
            return (
              <div
                className="ot-input"
                data-loaded={!!current}
                data-slot={slot}
                key={slot}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.currentTarget.dataset.over = 'true';
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) delete e.currentTarget.dataset.over;
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  delete e.currentTarget.dataset.over;
                  if (!busy) load(slot, e.dataTransfer);
                }}
              >
                <span className="ot-file-icon">{slot === 'photos' ? <Images /> : <FileSpreadsheet />}</span>
                <div>
                  <strong>{slots[slot]}</strong>
                  {slot === 'photos' && !current && <small>Opcional</small>}
                  <p title={last || undefined}>
                    {current
                      ? (slot === 'photos' ? current + ' fotos · ' : '') + (last?.split(/[\\/]/).pop() || last)
                      : last
                        ? 'Última ruta · ' + last
                        : slot === 'photos'
                          ? 'JPG, JPEG o PNG · Incluye las subcarpetas'
                          : slot === 'template'
                            ? 'Excel (.xlsx) con las hojas CUADRO e INFORME 0001'
                            : 'Excel (.xlsx) con las órdenes de trabajo'}
                  </p>
                </div>
                {slot === 'photos' && current !== 0 && (
                  <Button
                    disabled={busy}
                    variant="ghost"
                    onClick={() => {
                      setSources({ ...sources, files: [] });
                      setRows([]);
                      mark([]);
                      setStatus(undefined);
                    }}
                  >
                    Quitar ({current})
                  </Button>
                )}
                {!!current && <Check className="ot-ready" size={18} aria-label="Cargado" />}
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={slots[slot]}
                  disabled={busy}
                  onClick={() => load(slot)}
                >
                  {current ? <FolderOpen size={15} /> : <FolderInput size={15} />}
                  {current ? 'Cambiar' : 'Seleccionar'}
                </Button>
              </div>
            );
          })}
        </section>
      )}
      {rows.length > 0 && (
        <div className="ot-workspace" hidden={step !== 1}>
          <Review
            rows={rows}
            sources={sources}
            visible={step === 1}
            update={setRows}
            marked={marked}
            mark={mark}
            busy={busy}
          />
        </div>
      )}
      {step === 2 && (
        <section>
          <h2>
            Exportar {selected.length} de {rows.length} OT
          </h2>
          <p>El PDF y la vista previa usan Excel para Windows. Cada lote incluye verificacion.csv.</p>
          <fieldset disabled={locked} className="ot-fields">
            <Choice
              title="Formato"
              values={{ both: 'PDF y XLSX', pdf: 'PDF', xlsx: 'XLSX' }}
              value={format}
              change={setFormat}
            />
            <Choice
              title="Modo"
              values={{ individual: 'Individual', consolidated: 'Consolidado', both: 'Ambos' }}
              value={mode}
              change={setMode}
            />
            <Choice
              title="Alcance"
              values={{ all: 'Todas', marked: 'Marcadas', ot: 'Rango de OT', date: 'Rango de fechas' }}
              value={scope}
              change={(s) => {
                setScope(s);
                setRange(['', '']);
              }}
            />
            {['ot', 'date'].includes(scope) &&
              ['Desde', 'Hasta'].map((s, i) => (
                <label key={s}>
                  {s}
                  <input
                    type={scope === 'date' ? 'date' : 'text'}
                    value={range[i]}
                    onChange={(e) => setRange(range.map((v, j) => (j === i ? e.target.value : v)))}
                  />
                </label>
              ))}
            <Choice title="Destino" values={{ folder: 'Carpeta', zip: 'ZIP' }} value={zip} change={setZip} />
            {zip === 'zip' && (
              <label>
                Máximo por parte (MB)
                <input
                  type="number"
                  min="0.01"
                  max="2048"
                  step="0.01"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                />
              </label>
            )}
          </fieldset>
          {zip === 'zip' && <p>Para abrir un ZIP dividido, guarda todas las partes juntas y abre .001 con 7-Zip.</p>}
          <div aria-live="polite">
            {job && (
              <>
                <progress max={100} value={status?.progress ?? 0} /> {status?.current_file || 'Iniciando…'}
                <Button
                  disabled={cancel}
                  variant="secondary"
                  onClick={() =>
                    void act(async () => {
                      await otApi.cancel(job);
                      setCancel(true);
                    })
                  }
                >
                  {cancel ? 'Cancelando…' : 'Cancelar'}
                </Button>
              </>
            )}
            {status?.result?.errors?.map((e) => (
              <p role="alert" key={e}>
                {e}
              </p>
            ))}
            {status?.result?.error && <p role="alert">{status.result.error}</p>}
            {status?.result?.cancelled && <p>Lote cancelado.</p>}
            {status?.result?.folder && (
              <p>
                {status.ok_count} informes · {status.result.differences} diferencias · {status.result.folder}
              </p>
            )}
          </div>
        </section>
      )}
      <footer>
        {step > 0 && (
          <Button
            variant="secondary"
            disabled={locked}
            onClick={() => {
              setStep(step - 1);
              setError('');
              setStatus(undefined);
            }}
          >
            Atrás
          </Button>
        )}
        {step === 0 && (
          <Button
            pending={busy}
            pendingLabel="Cargando…"
            disabled={busy || !sources.template || !sources.cuadro}
            onClick={() => void act(review)}
          >
            Revisar <ArrowRight size={16} />
          </Button>
        )}
        {step === 1 && (
          <Button
            disabled={busy}
            onClick={() => {
              setError('');
              setStep(2);
            }}
          >
            Exportar <ArrowRight size={16} />
          </Button>
        )}
        {step === 2 && (
          <Button
            disabled={locked || !selected.length || (zip === 'zip' && !(+limit >= 0.01 && +limit <= 2048))}
            onClick={() => void act(generate)}
          >
            Generar
          </Button>
        )}
      </footer>
    </main>
  );
}
