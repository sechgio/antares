import { useEffect, useState, type FormEvent } from 'react';
import { useToast } from '../../hooks/useToast';
import { saveAgentReviewSource } from '../espacios/utils/agentReviewSource';
import type { AgentReviewDraft } from './agentReviewDraft';
import { errorMessage } from '../../utils/errors';
import { createTarea, fetchEspacios, fetchProyectos } from '../espacios/api/espaciosApi';
import { writeEspaciosFocusTarget } from '../espacios/utils/focusTarget';
import Button from '../ui/Button';
import Input from '../ui/Input';
import ThemedSelect from '../ui/ThemedSelect';

type Destination = { value: string; label: string; espacioId: string };

async function createTaskWithReview({
  project, userId, title, description, review, onLinkError,
}: {
  project: string; userId: string; title: string; description: string; review?: AgentReviewDraft; onLinkError: () => void;
}) {
  const details = review && description.trim();
  const tarea = await createTarea(project, { title: title.trim(), ...(details ? { description: details } : {}) }, userId);
  if (review) {
    try {
      saveAgentReviewSource(userId, tarea.id, review.source);
    } catch {
      onLinkError();
    }
  }
  return tarea;
}

function ReviewDescription({ review, description, onChange, disabled }: {
  review?: AgentReviewDraft; description: string; onChange: (value: string) => void; disabled: boolean;
}) {
  if (!review) return null;
  return (
    <label className="block space-y-1">
      <span>Descripción para el equipo</span>
      <textarea
        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2"
        value={description}
        onChange={(event) => onChange(event.target.value)}
        rows={4}
        disabled={disabled}
        maxLength={2000}
      />
      <span className="block text-sm text-[var(--text-secondary)]">
        El proyecto elegido verá esta descripción. El enlace al origen queda solo en este equipo y esta cuenta.
      </span>
    </label>
  );
}

function submitLabel(review?: AgentReviewDraft) {
  return review ? 'Crear revisión en Espacios' : 'Crear tarea en Espacios';
}

export default function AgentTaskToEspacios({
  taskTitle,
  review,
  userId,
  onBack,
  onOpenEspacios,
}: {
  taskTitle: string;
  review?: AgentReviewDraft;
  userId: string;
  onBack: () => void;
  onOpenEspacios: () => void;
}) {
  const { addToast } = useToast();
  const [description, setDescription] = useState(review?.description ?? '');
  const [title, setTitle] = useState(taskTitle);
  const [destinations, setDestinations] = useState<Destination[] | null>(null);
  const [proyectoId, setProyectoId] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const destination = destinations?.find(({ value }) => value === proyectoId);

  useEffect(() => {
    void fetchEspacios()
      .then(async (espacios) => {
        const groups = await Promise.all(
          espacios.map(async (espacio) =>
            (await fetchProyectos(espacio.id)).map((proyecto) => ({
              value: proyecto.id,
              label: `${espacio.name} · ${proyecto.name}`,
              espacioId: espacio.id,
            })),
          ),
        );
        setDestinations(groups.flat());
      })
      .catch((failure) => {
        setError(errorMessage(failure, 'No se pudieron cargar los proyectos'));
      });
  }, []);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !destination || !title.trim()) return;
    setSaving(true);
    setError('');
    try {
      const tarea = await createTaskWithReview({
        project: destination.value, userId, title, description, review,
        onLinkError: () => addToast({ type: 'info', message: 'La tarea se creó, pero no se pudo guardar el enlace al origen en este equipo.' }),
      });
      writeEspaciosFocusTarget({ espacioId: destination.espacioId, proyectoId, tareaId: tarea.id });
      onOpenEspacios();
    } catch (failure) {
      setError(errorMessage(failure, 'No se pudo crear la tarea en Espacios'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="space-y-3 text-base" onSubmit={(event) => void save(event)}>
      <label className="block space-y-1">
        <span>Título en Espacios</span>
        <Input
          className="w-full"
          value={title}
          disabled={saving}
          required
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <ReviewDescription review={review} description={description} onChange={setDescription} disabled={saving} />
      <ThemedSelect
        aria-label="Proyecto de Espacios"
        value={proyectoId}
        placeholder="Elige un proyecto"
        disabled={saving || !destinations?.length}
        options={destinations ?? []}
        onChange={setProyectoId}
      />
      {!error && destinations === null && <p role="status">Cargando proyectos…</p>}
      {destinations?.length === 0 && <p role="status">No hay proyectos disponibles.</p>}
      {error && (
        <p role="alert" className="text-[var(--accent-red)]">
          {error}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onBack}>
          Volver a la lista
        </Button>
        <Button type="submit" size="sm" disabled={saving || !destination || !title.trim()} pending={saving} pendingLabel="Creando…">
          {submitLabel(review)}
        </Button>
      </div>
    </form>
  );
}
