import { useEffect, useState } from 'react';
import { ArrowRight, Download, FileText, Info, X } from 'lucide-react';
import { otApi, type OtInputs, type OtRow, type OtStatus } from '../../api/informesOtApi';
import { systemApi } from '../../api/systemApi';
import Button from '../ui/Button';
import DatePicker from '../ui/DatePicker';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import MiddleTruncate from '../ui/MiddleTruncate';
import { SegmentedControl } from '../ui/SegmentedControl';
import Toggle from '../ui/Toggle';
import Setup from './Setup';
import LivePreview from './LivePreview';
import Review, { Choice } from './Review';
import { inputs, type Slot } from './inputs';
import './ot.css';
import './review.css';

function payload(rows: OtRow[]) {
  return rows.map(({ row, photos, revision }) => ({ row, photos, revision }));
}

function ExportProgress({
  status,
  cancelling,
  onCancel,
}: {
  status?: OtStatus;
  cancelling: boolean;
  onCancel: () => void;
}) {
  const percent = Math.max(0, Math.min(100, status?.progress ?? 0));
  const file = status?.current_file || 'Iniciando…';
  const label = cancelling ? 'Cancelando…' : file.replace(/^INFORME (.+) - SGIO /, 'Informe $1 · SGIO ');
  return (
    <footer className="ot-progress">
      <div className="ot-progress-detail">
        <div role="status">
          <MiddleTruncate text={label} title={file} tail={8} />
          <strong>{percent}%</strong>
        </div>
        <div
          role="progressbar"
          aria-label="Progreso del lote"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span style={{ transform: `translateX(${percent - 100}%)` }} />
        </div>
      </div>
      <WithHoverTooltip placement="top" label="Cancelar exportación">
        <Button variant="ghost" size="none" aria-label="Cancelar exportación" disabled={cancelling} onClick={onCancel}>
          <X size={16} />
        </Button>
      </WithHoverTooltip>
    </footer>
  );
}

export default function InformesOT() {
  const [{ exporting, animate }, setPanel] = useState({ exporting: false, animate: false });
  const [advance, setAdvance] = useState<'auto' | 'manual'>('auto');
  const [previewJob, setPreviewJob] = useState('');
  const [sources, setSources] = useState<OtInputs>({ template: '', cuadro: '', files: [] });
  const [manualTemplate, setManualTemplate] = useState<boolean>();
  const [folder, setFolder] = useState('');
  const [sourceVersion, setSourceVersion] = useState(0);
  const [rows, setRows] = useState<OtRow[]>([]);
  const [marked, mark] = useState<number[]>([]);
  const [working, setBusy] = useState(false);
  const busy = working || manualTemplate === undefined;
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
  const [live, setLive] = useState(false);
  useEffect(() => {
    let active = true;
    otApi.defaultTemplate().then(
      (template) => {
        if (!active) return;
        setManualTemplate(!template);
        if (template) setSources((current) => ({ ...current, template }));
      },
      (reason) => {
        if (!active) return;
        setManualTemplate(true);
        setError(String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, []);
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
  async function inspect(next: typeof sources) {
    if (!next.template || !next.cuadro) return;
    const data = await otApi.review(next);
    if (!data.rows.length) throw new Error('El cuadro no contiene filas visibles con datos.');
    setRows(data.rows);
  }
  async function changeSources(next: typeof sources) {
    setSourceVersion((version) => version + 1);
    setSources(next);
    setRows([]);
    mark([]);
    setStatus(undefined);
    await inspect(next);
  }
  function load(slot: Slot, drop?: DataTransfer) {
    void act(async () => {
      const result = await inputs(slot, drop);
      if (!result) return;
      if (slot === 'photos') setFolder(result.label);
      await changeSources({
        ...sources,
        ...(slot === 'photos' ? { files: result.paths } : { [slot]: result.paths[0] }),
      });
    });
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
      ...(live && { live_preview: true, pdf_preview: true }),
    });
    if (!result.started) throw new Error('No se pudo iniciar el lote. Espera a que termine otro trabajo.');
    setStatus(undefined);
    setPreviewJob(live ? result.job_id : '');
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
  const options = exporting && (
    <div className="ot-setup ot-export" data-enter={animate}>
      {error && <p role="alert">{error}</p>}
      <section>
        <header>
          <h2>Exportar</h2>
          <WithHoverTooltip label="El PDF y la vista previa requieren Excel para Windows.">
            <span tabIndex={0} role="img" aria-label="El PDF y la vista previa requieren Excel para Windows.">
              <Info size={14} />
            </span>
          </WithHoverTooltip>
          <small aria-live="polite">
            {selected.length === rows.length ? rows.length : `${selected.length} de ${rows.length}`} OT
          </small>
        </header>
        <fieldset disabled={locked} className="ot-fields">
          <Choice
            segmented
            title="Formato"
            values={{ pdf: 'PDF', xlsx: 'XLSX', both: 'PDF y XLSX' }}
            value={format}
            change={setFormat}
          />
          <Choice
            segmented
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
          {['ot', 'date'].includes(scope) && (
            <div className="ot-range">
              {['Desde', 'Hasta'].map((label, i) => {
                const change = (value: string) => setRange(range.map((v, j) => (j === i ? value : v)));
                return scope === 'date' ? (
                  <DatePicker
                    key={label}
                    label={label}
                    value={range[i]}
                    onChange={change}
                    placeholder="dd/mm/aaaa"
                    size="sm"
                    disabled={locked}
                  />
                ) : (
                  <label key={label}>
                    {label}
                    <input type="text" value={range[i]} onChange={(e) => change(e.target.value)} />
                  </label>
                );
              })}
            </div>
          )}
          <Choice segmented title="Destino" values={{ folder: 'Carpeta', zip: 'ZIP' }} value={zip} change={setZip} />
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
        <div className="ot-live-option">
          <label htmlFor="ot-live">Vista previa en vivo</label>
          <Toggle id="ot-live" checked={live} onChange={setLive} disabled={locked} />
        </div>
        {live && !job && (
          <SegmentedControl
            aria-label="Avance de informes"
            value={advance}
            disabled={locked}
            onChange={setAdvance}
            options={[
              { value: 'auto', label: 'Automático' },
              { value: 'manual', label: 'Uno a uno' },
            ]}
          />
        )}
        {zip === 'zip' && <p>Para abrir un ZIP dividido, guarda todas las partes juntas y abre .001 con 7-Zip.</p>}
        <div aria-live="polite">
          {status?.result?.errors?.map((e) => (
            <p role="alert" key={e}>
              {e}
            </p>
          ))}
          {status?.result?.error && <p role="alert">{status.result.error}</p>}
          {status?.result?.cancelled && <p>Lote cancelado.</p>}
          {status?.result?.folder && (
            <span className="sr-only">
              {status.ok_count === 1 ? '1 informe generado' : `${status.ok_count} informes generados`}
            </span>
          )}
          {!!status?.result?.differences && (
            <p role="alert">
              {status.result.differences === 1 ? '1 diferencia' : `${status.result.differences} diferencias`} en la
              verificación.
            </p>
          )}
        </div>
      </section>
      {job ? (
        <ExportProgress
          status={status}
          cancelling={busy || cancel}
          onCancel={() =>
            void act(async () => {
              const result = await otApi.cancel(job);
              if (!result.cancelled) throw new Error('No se pudo cancelar la exportación.');
              setCancel(true);
            })
          }
        />
      ) : (
        <footer>
          <Button
            variant="secondary"
            disabled={locked}
            onClick={(event) => {
              setPanel({ exporting: false, animate: event.detail > 0 });
              setError('');
              setStatus(undefined);
              setPreviewJob('');
            }}
          >
            Atrás
          </Button>
          <Button
            disabled={locked || !selected.length || (zip === 'zip' && !(+limit >= 0.01 && +limit <= 2048))}
            onClick={() => void act(generate)}
          >
            <Download size={15} /> Generar
          </Button>
        </footer>
      )}
    </div>
  );
  return (
    <main className="ot">
      <h1 className="sr-only">Informes OT – Máquina de balde</h1>
      <Review
        key={sourceVersion}
        rows={rows}
        sources={sources}
        update={setRows}
        marked={marked}
        mark={mark}
        busy={locked}
      >
        {(controls, preview) => (
          <>
            <div className="ot-files" hidden={exporting} data-enter={animate}>
              <Setup
                labels={{
                  template: typeof sources.template === 'string' ? sources.template : '',
                  cuadro: sources.cuadro,
                  photos: sources.files.length ? folder : '',
                }}
                photoCount={sources.files.length}
                photoKey={rows.length ? ('ID' in rows[0].values ? 'ID' : 'SGIO') : undefined}
                manualTemplate={!!manualTemplate}
                busy={busy}
                error={error}
                load={load}
                clearPhotos={() => void act(() => changeSources({ ...sources, files: [] }))}
                footer={
                  <Button
                    pending={busy}
                    pendingLabel="Cargando…"
                    disabled={busy || !sources.template || !sources.cuadro}
                    onClick={(event) =>
                      void act(async () => {
                        if (!rows.length) await inspect(sources);
                        setPanel({ exporting: true, animate: event.detail > 0 });
                      })
                    }
                  >
                    Exportar <ArrowRight size={16} />
                  </Button>
                }
              >
                {controls}
              </Setup>
            </div>
            {options}
            <div className="ot-workspace" hidden={!!previewJob && live}>
              {preview || (
                <div className="ot-welcome">
                  <FileText size={36} strokeWidth={1.4} />
                  <h2>Informes OT · Máquina de balde</h2>
                  <p role="status">
                    {busy
                      ? 'Cargando archivos…'
                      : error
                        ? 'Revisa los archivos para ver el informe.'
                        : rows.length
                          ? 'Selecciona una OT.'
                          : !sources.template && !sources.cuadro
                            ? 'Arrastra la plantilla y el cuadro al panel lateral.'
                            : sources.template
                              ? 'Selecciona el cuadro de detalle.'
                              : 'Selecciona la plantilla.'}
                  </p>
                </div>
              )}
            </div>
            {previewJob && (
              <LivePreview
                key={previewJob}
                job={job}
                rows={rows}
                total={selected.length}
                enabled={live}
                manual={advance === 'manual'}
              />
            )}
          </>
        )}
      </Review>
    </main>
  );
}
