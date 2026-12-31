import ThemedSelect from '../ui/ThemedSelect';
import { mergePreferences, preferences, type Preferences } from './responsePreferences';

export default function ResponseControls({
  value,
  change,
  personal = false,
}: {
  value: string;
  change: (markdown: string) => void;
  personal?: boolean;
}) {
  const choice = preferences(value);
  const label = personal ? 'Tus preferencias generales' : 'Respuestas de este agente';
  const options = (items: string[]) => [
    { label: 'Automático', value: '' },
    ...items.map((item) => ({ label: item[0].toUpperCase() + item.slice(1), value: item })),
  ];
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm text-[var(--text-secondary)]">{label}</legend>
      <div className="grid grid-cols-2 gap-2">
        <span className="text-sm">Extensión</span>
        <span className="text-sm">Trato</span>
        <ThemedSelect
          aria-label={label + ' · Extensión'}
          options={options(['breve', 'normal', 'detallada'])}
          value={choice.length ?? ''}
          onChange={(v) => change(mergePreferences(value, { length: (v || undefined) as Preferences['length'] }))}
        />
        <ThemedSelect
          aria-label={label + ' · Trato'}
          options={options(['tú', 'usted'])}
          value={choice.address ?? ''}
          onChange={(v) => change(mergePreferences(value, { address: (v || undefined) as Preferences['address'] }))}
        />
      </div>
      {choice.direct && (
        <label className="flex gap-2 text-sm">
          <input type="checkbox" checked onChange={() => change(mergePreferences(value, { direct: false }))} />
          Responder cada parte en orden
        </label>
      )}
    </fieldset>
  );
}
