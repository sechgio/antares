import { useMemo, useState } from 'react';
import { ArrowUp, FilePlus2, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import type { DesignCanvasListItem, DesignCanvasTrashItem } from '@/api/designApi';
import type { AiProviderSpec } from '@/api/aiProvidersApi';
import Button from '@/components/ui/Button';
import ThemedSelect from '@/components/ui/ThemedSelect';
import { useLocalStorageState } from '@/hooks/useLocalStorageState';
import BoardThumb from './BoardThumb';
import { PROJECT_KINDS, projectBrief, trashDaysLeft, type ProjectKind, type ProjectModel } from './designProject';

const KIND_IDS = new Set<string>(PROJECT_KINDS.map((kind) => kind.id));

interface DesignHomeProps {
  providers: AiProviderSpec[];
  model: ProjectModel | null;
  onModelChange: (model: ProjectModel) => void;
  canvases: DesignCanvasListItem[];
  busy: boolean;
  error: string | null;
  onStart: (prompt: string, brief: string) => void;
  onOpen: (id: string) => void;
  onDelete: (item: DesignCanvasListItem) => void;
  trash?: DesignCanvasTrashItem[];
  onRestoreDeleted?: (item: DesignCanvasTrashItem) => void;
  onPurgeDeleted?: (item: DesignCanvasTrashItem) => void;
  onBlank: () => void;
}

function when(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  return new Date(time).toLocaleDateString('es', { day: 'numeric', month: 'short' });
}

export default function DesignHome(props: DesignHomeProps) {
  const { providers, model, onModelChange, canvases, busy, error, onStart } = props;
  const [prompt, setPrompt] = useState('');
  const [kind, setKind] = useLocalStorageState<ProjectKind>('design.projectKind', {
    parse: (raw) => (KIND_IDS.has(raw) ? (raw as ProjectKind) : 'libre'),
    fallback: 'libre',
    serialize: (value) => value,
  });
  const [sketch, setSketch] = useLocalStorageState('design.sketch', {
    parse: (raw) => raw === 'true',
    fallback: false,
  });
  const options = useMemo(() => providers.map((p) => ({ value: p.id, label: p.label })), [providers]);
  const current = providers.find((p) => p.id === model?.provider);
  const canSubmit = Boolean(prompt.trim() && model?.provider);
  const brief = projectBrief(kind, sketch).trimEnd();
  const submit = () => {
    if (canSubmit && !busy) onStart(prompt, brief);
  };

  return (
    <div className="ds-home" data-surface="design">
      <section className="ds-hero">
        <h1>¿Qué diseñamos hoy?</h1>
        <p>Describe la pieza y el agente la diseña en un lienzo con artboards que después editas a mano.</p>
        <form
          className="ds-composer"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <textarea
            aria-label="Describe lo que quieres generar"
            placeholder="Describe lo que quieres generar…"
            value={prompt}
            rows={4}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {brief && <p className="whitespace-pre-wrap text-sm text-[var(--text-secondary)]">{brief.trim()}</p>}
          <div className="ds-composer-row">
            <div className="ds-model">
              <ThemedSelect
                aria-label="Proveedor"
                value={model?.provider ?? ''}
                onChange={(provider) =>
                  onModelChange({ provider, model: providers.find((p) => p.id === provider)?.default_model })
                }
                options={options}
                placeholder="Sin proveedor"
              />
              <input
                aria-label="Modelo"
                value={model?.model ?? ''}
                placeholder={current?.default_model ?? 'modelo'}
                onChange={(e) => model && onModelChange({ ...model, model: e.target.value })}
              />
            </div>
            <Button
              type="submit"
              variant="none"
              size="none"
              className="ds-send"
              disabled={!canSubmit}
              pending={busy}
              pendingLabel={<Loader2 className="h-4 w-4 animate-spin" />}
              aria-label="Enviar"
            >
              <ArrowUp className="h-4 w-4" />
            </Button>
          </div>
        </form>
        <p className="ds-hint">Ctrl + Enter para enviar · incluye objetivo, contenido, estilo y formato</p>
        {providers.length === 0 && (
          <p className="ds-hint">No hay ningún proveedor con clave guardada. Añade una en Ajustes → IA.</p>
        )}
        {error && (
          <p className="ds-error" role="alert">
            {error}
          </p>
        )}
        <div className="ds-brief">
          <div className="ds-seg" role="radiogroup" aria-label="Tipo de proyecto">
            {PROJECT_KINDS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={kind === item.id}
                onClick={() => setKind(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="ds-seg" role="radiogroup" aria-label="Fidelidad">
            <button type="button" role="radio" aria-checked={!sketch} onClick={() => setSketch(false)}>
              Alta fidelidad
            </button>
            <button type="button" role="radio" aria-checked={sketch} onClick={() => setSketch(true)}>
              Boceto
            </button>
          </div>
        </div>
      </section>

      <section className="ds-section" aria-label="Proyectos recientes">
        <header>
          <h2>Proyectos recientes</h2>
          <button type="button" className="ds-ghost" onClick={props.onBlank}>
            <FilePlus2 className="h-3.5 w-3.5" />
            Lienzo en blanco
          </button>
        </header>
        {canvases.length === 0 ? (
          <p className="ds-empty">Las creaciones aparecerán aquí</p>
        ) : (
          <div className="ds-grid">
            {canvases.map((item) => (
              <article key={item.id} className="ds-card">
                <button
                  type="button"
                  className="ds-card-open"
                  onClick={() => props.onOpen(item.id)}
                  aria-label={`Abrir ${item.name}`}
                >
                  {item.cover ? (
                    <BoardThumb
                      html={item.cover.html}
                      w={item.cover.w}
                      h={item.cover.h}
                      title={`Portada de ${item.name}`}
                    />
                  ) : (
                    <span className="ds-thumb ds-thumb-empty" aria-hidden="true" />
                  )}
                  <span className="ds-card-name">{item.name}</span>
                  <span className="ds-card-meta">
                    {item.boardCount} artboards · {when(item.updatedAt)}
                  </span>
                </button>
                <button
                  type="button"
                  className="ds-card-delete"
                  onClick={() => props.onDelete(item)}
                  aria-label={`Eliminar ${item.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </article>
            ))}
          </div>
        )}
      </section>

      {props.trash && props.trash.length > 0 && (
        <section className="ds-section" aria-label="Papelera">
          <header>
            <h2>Papelera</h2>
          </header>
          <ul className="ds-trash">
            {props.trash.map((item) => {
              const left = trashDaysLeft(item.deletedAt);
              return (
                <li key={item.id}>
                  <span className="ds-trash-name">{item.name}</span>
                  <span className="ds-card-meta">
                    {item.boardCount} artboards · eliminado el {when(item.deletedAt)}
                    {left !== null && ` · se borra en ${left === 1 ? '1 día' : `${left} días`}`}
                  </span>
                  <button
                    type="button"
                    className="ds-ghost"
                    onClick={() => props.onRestoreDeleted?.(item)}
                    aria-label={`Restaurar ${item.name}`}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restaurar
                  </button>
                  <button
                    type="button"
                    className="ds-ghost"
                    onClick={() => props.onPurgeDeleted?.(item)}
                    aria-label={`Eliminar definitivamente ${item.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Eliminar definitivamente
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
