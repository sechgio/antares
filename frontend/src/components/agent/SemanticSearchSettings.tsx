import { useEffect, useState } from 'react';
import { agentApi, type EmbeddingKeyAction, type EmbeddingStatus } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import Toggle from '../ui/Toggle';
import { CARD, HINT, Row } from './AgentEditorParts';

const label = 'Búsqueda semántica de memoria';

export default function SemanticSearchSettings() {
  const [saved, setSaved] = useState<EmbeddingStatus>();
  const [draft, setDraft] = useState<EmbeddingStatus>();
  const [keyAction, setKeyAction] = useState<EmbeddingKeyAction>('keep');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [applied, setApplied] = useState(false);
  useEffect(() => {
    let live = true;
    agentApi
      .agentEmbeddingsGet()
      .then((settings) => {
        if (live) {
          setSaved(settings);
          setDraft(settings);
        }
      })
      .catch((err) => {
        if (live) setError(errorMessage(err, 'No se pudo consultar la búsqueda semántica'));
      });
    return () => {
      live = false;
    };
  }, []);

  if (!draft || !saved)
    return (
      <p className={HINT} role="status">
        {error || 'Cargando búsqueda semántica…'}
      </p>
    );
  const { enabled, provider, url, model } = draft;
  const hasKey = saved.has_key && saved.url === url.trim();
  const changed =
    enabled !== saved.enabled ||
    (enabled && (provider !== saved.provider || url !== saved.url || model !== saved.model || keyAction !== 'keep'));
  async function apply() {
    setSaving(true);
    setError('');
    try {
      const result = await agentApi.agentEmbeddingsSet({
        enabled,
        provider,
        url: url.trim(),
        model: model.trim(),
        key_action: keyAction,
      });
      setSaved(result);
      setDraft(result);
      setKeyAction('keep');
      setApplied(true);
    } catch (err) {
      setError(errorMessage(err, 'No se pudo guardar la búsqueda semántica'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <fieldset
      disabled={saving}
      className={CARD}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
      }}
    >
      <Row label={label} hint="Para todos los agentes con memoria. La búsqueda por palabras sigue activa.">
        <Toggle
          aria-label={label}
          checked={enabled}
          onChange={(value) => {
            setDraft({ ...saved, enabled: value });
            setApplied(false);
            setKeyAction('keep');
            setError('');
          }}
        />
      </Row>
      {enabled && (
        <div className="space-y-3 py-3 text-sm text-[var(--text-secondary)]">
          <SegmentedControl<EmbeddingStatus['provider']>
            aria-label="Proveedor de embeddings"
            value={provider}
            onChange={(value) => {
              if (provider === value) return;
              setDraft({ ...draft, provider: value, url: '', model: '' });
              setKeyAction('keep');
            }}
            options={[
              { value: 'local', label: 'Local' },
              { value: 'remote', label: 'Remoto' },
            ]}
          />
          <p className={HINT}>
            {provider === 'remote'
              ? 'El proveedor recibirá tus consultas, recuerdos y fragmentos de chats autorizados. Puede cobrar por el uso.'
              : 'Usa un servidor de embeddings compatible con OpenAI en este equipo.'}
          </p>
          <label className="block space-y-1">
            URL de embeddings
            <Input
              className="w-full"
              value={url}
              maxLength={512}
              autoComplete="off"
              placeholder={provider === 'local' ? 'http://127.0.0.1:11434/v1/embeddings' : 'https://…/v1/embeddings'}
              onChange={(event) => setDraft({ ...draft, url: event.target.value })}
            />
          </label>
          <label className="block space-y-1">
            Modelo de embeddings
            <Input
              className="w-full"
              value={model}
              maxLength={128}
              autoComplete="off"
              onChange={(event) => setDraft({ ...draft, model: event.target.value })}
            />
          </label>
          <label className="block space-y-1">
            Clave del proveedor
            <select
              value={keyAction}
              onChange={(event) => setKeyAction(event.target.value as EmbeddingKeyAction)}
              className="block w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2"
            >
              <option value="keep">{hasKey ? 'Conservar la clave' : 'Sin clave'}</option>
              <option value="replace">{hasKey ? 'Cambiar' : 'Introducir'} clave en Windows</option>
              {hasKey && <option value="clear">Eliminar clave guardada</option>}
            </select>
          </label>
          {saved.environment && (
            <p className={HINT}>Al aplicar, estos ajustes sustituirán a las variables de entorno.</p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="py-2 text-sm text-[var(--accent-red)]">
          {error}
        </p>
      )}
      {changed ? (
        <div className="flex flex-wrap items-center justify-between gap-2 py-3">
          <span className={HINT}>Se guarda por separado del perfil.</span>
          <Button
            type="button"
            size="sm"
            pending={saving}
            disabled={enabled && (!url.trim() || !model.trim())}
            onClick={() => void apply()}
          >
            Aplicar búsqueda
          </Button>
        </div>
      ) : (
        applied && (
          <p role="status" className={HINT}>
            Ajustes de búsqueda guardados.
          </p>
        )
      )}
    </fieldset>
  );
}
