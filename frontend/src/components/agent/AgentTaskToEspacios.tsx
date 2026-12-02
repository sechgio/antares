import { useEffect, useState, type FormEvent } from 'react';
import { errorMessage } from '../../utils/errors';
import { createTarea, fetchEspacios, fetchProyectos } from '../espacios/api/espaciosApi';
import { writeEspaciosFocusTarget } from '../espacios/utils/focusTarget';
import Button from '../ui/Button';
import Input from '../ui/Input';
import ThemedSelect from '../ui/ThemedSelect';

type Destination = { value: string; label: string; espacioId: string };

export default function AgentTaskToEspacios({
  taskTitle,
  userId,
  onBack,
  onOpenEspacios,
}: {
  taskTitle: string;
  userId: string;
  onBack: () => void;
  onOpenEspacios: () => void;
}) {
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
      const tarea = await createTarea(destination.value, { title: title.trim() }, userId);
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
          Crear tarea en Espacios
        </Button>
      </div>
    </form>
  );
}
