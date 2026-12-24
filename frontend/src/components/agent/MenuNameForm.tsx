import { useState, type FormEvent } from 'react';
import Button from '../ui/Button';
import Input from '../ui/Input';

interface MenuNameFormProps {
  label: string;
  initial: string;
  section?: boolean;
  showLabel?: boolean;
  onSave: (name: string) => Promise<void> | void;
  onCancel: () => void;
  onSaved: () => void;
}

export default function MenuNameForm({
  label,
  initial,
  section,
  showLabel,
  onSave,
  onCancel,
  onSaved,
}: MenuNameFormProps) {
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (saving || !value.trim()) return;
    setSaving(true);
    setFailed(false);
    try {
      await onSave(value.trim());
    } catch {
      setSaving(false);
      setFailed(true);
      return;
    }
    if (form.isConnected) onSaved();
  }

  return (
    <form className="space-y-2 p-1" aria-busy={saving} onSubmit={submit}>
      {showLabel && <p className="px-0.5 text-sm text-[var(--text-muted)]">{label}</p>}
      <Input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        readOnly={saving}
        maxLength={section ? 40 : 120}
        aria-label={label}
        className="w-full"
      />
      {failed && (
        <p role="alert" className="text-sm text-[var(--accent-red)]">
          No se pudo guardar el nombre. Inténtalo de nuevo.
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" size="sm" disabled={!value.trim()} pending={saving} pendingLabel="Guardando…">
          Guardar
        </Button>
      </div>
    </form>
  );
}
