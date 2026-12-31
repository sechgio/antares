import { useState } from 'react';
import { agentApi, type SkillSuggestion } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { InlineReview } from '../ui/Dialog';
import Textarea from '../ui/Textarea';
import { SkillEvidence } from './SkillDetail';
import { CATALOG_ROW, SectionHeading } from './catalogParts';

type Props = { rows: SkillSuggestion[]; refresh: () => Promise<void> };

function evidence(row: SkillSuggestion) {
  const date = new Date(row.last).toLocaleDateString('es-PE', { day: 'numeric', month: 'short', year: 'numeric' });
  return [
    row.sessions === 1 ? '1 sesión' : row.sessions + ' sesiones',
    row.verified + ' verificaciones',
    'Última vez el ' + date,
  ].join(' · ');
}

function Preview({ row, close, refresh }: { row: SkillSuggestion; close: () => void; refresh: Props['refresh'] }) {
  const [content, setContent] = useState(row.content);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { addToast } = useToast();
  async function decide(action: 'approve' | 'edit' | 'dismiss') {
    if (busy) return;
    setBusy(true);
    try {
      await agentApi.agentSkillDecide({ key: row.key, hash: row.hash, action, ...(action === 'edit' && { content }) });
      addToast({ type: 'success', message: action === 'dismiss' ? 'Sugerencia descartada' : 'Habilidad aprobada' });
      close();
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'No se pudo guardar la decisión'));
      setBusy(false);
    }
  }
  return (
    <InlineReview
      labelledBy="suggestion-title"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3 id="suggestion-title" className="break-words text-md font-semibold text-[var(--text-primary)]">
        {row.name}
      </h3>
      <p className="mt-1 text-sm text-[var(--text-muted)]">{evidence(row)}</p>
      <SkillEvidence source={row} />
      <p className="my-3 text-sm text-[var(--text-secondary)]">
        Revisa el contenido antes de compartirlo con los agentes de la biblioteca. La habilidad no concede permisos.
      </p>
      <div className="custom-scrollbar max-h-[48vh] overflow-auto">
        {edit ? (
          <Textarea
            aria-label="Contenido de la habilidad"
            className="w-full font-mono text-sm"
            rows={15}
            value={content}
            onChange={(e) => setContent(e.target.value)}
          />
        ) : (
          <>
            {row.diff && (
              <details open className="mb-3">
                <summary className="cursor-pointer text-sm font-medium">Cambios propuestos</summary>
                <pre className="whitespace-pre-wrap break-words text-sm">{row.diff}</pre>
              </details>
            )}
            <pre className="whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-input)] p-3 text-sm text-[var(--text-primary)]">
              {row.content}
            </pre>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-[var(--accent-red)]">
          {error}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={close}>
          Cancelar
        </Button>
        {!edit && (
          <Button variant="ghost" disabled={busy} onClick={() => void decide('dismiss')}>
            Descartar
          </Button>
        )}
        {!edit && (
          <Button variant="secondary" disabled={busy} onClick={() => setEdit(true)}>
            Editar y aprobar
          </Button>
        )}
        <Button
          variant="primary"
          disabled={busy || !content.trim()}
          onClick={() => void decide(edit ? 'edit' : 'approve')}
        >
          {edit ? 'Guardar y aprobar' : 'Aprobar'}
        </Button>
      </div>
    </InlineReview>
  );
}

export default function SkillSuggestions({ rows, refresh }: Props) {
  const [selected, setSelected] = useState<SkillSuggestion | null>(null);
  return (
    <section aria-label="Sugeridas" className="mt-4 space-y-2">
      <SectionHeading>Sugeridas</SectionHeading>
      {rows.map((row) => (
        <Button
          key={row.key}
          variant="none"
          size="none"
          className={CATALOG_ROW + ' w-full text-left'}
          onClick={() => setSelected(row)}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-base font-medium">{row.name}</span>
            <span className="block line-clamp-2 text-sm text-[var(--text-secondary)]">{row.description}</span>
            <span className="mt-1 block text-xs text-[var(--text-muted)]">{evidence(row)}</span>
          </span>
          <span className="shrink-0 text-sm text-[var(--accent-primary)]">{row.diff ? 'Ver cambios' : 'Revisar'}</span>
        </Button>
      ))}
      {selected && <Preview key={selected.key} row={selected} close={() => setSelected(null)} refresh={refresh} />}
    </section>
  );
}
