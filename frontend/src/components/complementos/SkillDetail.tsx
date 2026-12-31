import { useState } from 'react';
import { agentApi, type AgentSkill, type AgentSkillReview, type SkillVersion } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { LAYERS } from '../agent/memoryFilter';
import MessageMarkdown from '../agent/MessageMarkdown';
import { fileChange } from '../agent/diffLines';
import { FileDiff } from '../agent/FileDiff';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import Textarea from '../ui/Textarea';
import SkillHistory from './SkillHistory';

export function SkillEvidence({ source }: { source: Pick<AgentSkill, 'source_layer' | 'evidence_ids'> }) {
  if (!source.source_layer || !source.evidence_ids?.length) return null;
  return (
    <details className="my-2 break-all text-xs text-[var(--text-muted)]">
      <summary className="cursor-pointer">Evidencia · {LAYERS[source.source_layer]}</summary>
      {source.evidence_ids.join(' · ')}
    </details>
  );
}

export function SkillPreview({ review }: { review: AgentSkillReview }) {
  const versions = review.versions ?? [];
  return (
    <>
      {!versions[versions.length - 1]?.evidence_ids?.length && <SkillEvidence source={review.skill} />}
      {review.warnings?.map((warning) => (
        <p role="note" key={warning} className="text-sm text-[var(--accent-yellow)]">
          {warning}
        </p>
      ))}
      {review.body && (
        <div className="[&_.agent-markdown>*+*]:mt-2 [&_.agent-markdown>h3]:mt-4 break-words rounded-xl bg-[var(--bg-input)] p-4 text-base leading-relaxed">
          <MessageMarkdown text={review.body} staticCode />
        </div>
      )}
    </>
  );
}

interface Props {
  review: AgentSkillReview;
  source: string | null;
  onClose: () => void;
  refresh: () => Promise<void>;
  onTrySkill?: (skill: AgentSkill) => void;
}

export default function SkillDetail({ review, source, onClose, refresh, onTrySkill }: Props) {
  const { skill, hash } = review;
  const [mode, setMode] = useState<'read' | 'edit' | 'diff'>('read');
  const [description, setDescription] = useState(skill.description);
  const [body, setBody] = useState(review.body ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState<number>();
  function restore(version: SkillVersion) {
    if (!review.editable || version.body === undefined || !version.description) return;
    setRestoring(version.number);
    setDescription(version.description);
    setBody(version.body);
    setMode('diff');
  }
  const changed =
    description.trim() &&
    (description.trim() !== skill.description || body.trimEnd() !== (review.body ?? '').trimEnd());
  const change =
    mode === 'diff' &&
    fileChange('fs_edit', {
      old: skill.description + '\n\n' + (review.body ?? ''),
      new: description.trim() + '\n\n' + body,
    });
  async function approve() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'diff') {
        await agentApi.agentSkillCreate({
          name: skill.name,
          description: description.trim(),
          body,
          expected_revision_id: hash,
        });
      } else {
        await agentApi.agentSkillApprove(skill.id, hash, skill.enabled === false);
      }
      onClose();
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'No se pudo guardar la habilidad.'));
      setBusy(false);
    }
  }

  return (
    <DialogSurface
      portal
      onClose={() => {
        if (!busy) onClose();
      }}
      labelledBy="skill-detail-title"
      className="max-w-[38rem] space-y-4 p-6"
    >
      <header>
        <h3 id="skill-detail-title" className="break-words text-md font-semibold">
          {skill.name}
        </h3>
        <p className="text-sm text-[var(--text-muted)]">{source}</p>
        {skill.author && <p className="text-sm">Autor · {skill.author}</p>}
        {skill.location && (
          <p className="mt-1 break-all font-mono text-xs text-[var(--text-muted)]">{skill.location}</p>
        )}
      </header>
      <div className="custom-scrollbar max-h-[52vh] space-y-3 overflow-auto pr-1">
        {mode === 'read' && (
          <>
            <p className="whitespace-pre-wrap break-words text-base text-[var(--text-secondary)]">
              {skill.description}
            </p>
            {review.versions && <SkillHistory versions={review.versions} restore={restore} />}
            <SkillPreview review={review} />
          </>
        )}
        {mode === 'edit' && (
          <>
            <label className="block text-sm">
              Descripción
              <Textarea
                className="mt-1 w-full"
                maxLength={1024}
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              Instrucciones
              <Textarea
                className="mt-1 w-full font-mono"
                maxLength={65536}
                rows={11}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
          </>
        )}
        {restoring && (
          <p className="text-sm">
            La versión {restoring} se guardará como una nueva versión. Se conservará el historial.
          </p>
        )}
        {change && (
          <FileDiff
            change={change}
            className="max-h-72 [&_[data-kind=add]]:bg-[color:color-mix(in_srgb,var(--accent-green)_10%,transparent)] [&_[data-kind=remove]]:bg-[color:color-mix(in_srgb,var(--accent-red)_10%,transparent)]"
          />
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-[var(--accent-red)]">
          {error}
        </p>
      )}
      <footer className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {mode === 'read' ? 'Cerrar' : 'Cancelar'}
        </Button>
        {mode === 'read' && (
          <>
            {review.editable && (
              <Button variant="secondary" onClick={() => setMode('edit')}>
                Editar
              </Button>
            )}
            {skill.provenance === 'starter' && (
              <Button variant="secondary" disabled={busy} onClick={() => void approve()}>
                {skill.enabled === false ? 'Activar' : 'Desactivar'}
              </Button>
            )}
            {skill.enabled !== false && onTrySkill && (
              <Button
                disabled={busy}
                onClick={() => {
                  onClose();
                  onTrySkill(skill);
                }}
              >
                Probar
              </Button>
            )}
          </>
        )}
        {mode === 'edit' && (
          <Button disabled={!changed} onClick={() => setMode('diff')}>
            Ver cambios
          </Button>
        )}
        {mode === 'diff' && (
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                if (restoring) {
                  setDescription(skill.description);
                  setBody(review.body ?? '');
                  setRestoring(undefined);
                  setError('');
                  setMode('read');
                } else setMode('edit');
              }}
            >
              {restoring ? 'Volver al historial' : 'Seguir editando'}
            </Button>
            <Button disabled={busy} onClick={() => void approve()}>
              {restoring ? 'Aprobar restauración' : 'Aprobar versión'}
            </Button>
          </>
        )}
      </footer>
    </DialogSurface>
  );
}
