import { useState } from 'react';
import Button from '../ui/Button';
import CopyButton from './CopyButton';
import { OpenUiDashboardTiles } from './OpenUiDashboardTiles';
import type { PrototypeScreen } from './openUiDashboard';

function SimulatedChoice({ choices }: { choices: string[] }) {
  const [choice, setChoice] = useState('');
  const [result, setResult] = useState('');
  if (!choices.length) return null;
  return (
    <form
      className="agent-openui__filters"
      onSubmit={(event) => {
        event.preventDefault();
        if (choices.includes(choice)) setResult(choice);
      }}
    >
      <label>
        Opción de prueba
        <select
          required
          value={choice}
          onChange={(event) => {
            setChoice(event.target.value);
            setResult('');
          }}
        >
          <option value="">Elige una opción</option>
          {choices.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      </label>
      <Button type="submit" size="sm" disabled={!choice}>
        Simular
      </Button>
      {result && <span role="status">Simulación: {result}. No se guardaron cambios.</span>}
    </form>
  );
}

export default function OpenUiPrototype({
  screens,
  screen,
  setScreen,
  expanded,
  source,
}: {
  screens: PrototypeScreen[];
  screen: number;
  setScreen: (index: number) => void;
  expanded: boolean;
  source?: string;
}) {
  const [narrow, setNarrow] = useState(false);
  const selected = screens[screen] ?? screens[0];
  return (
    <div className="agent-openui__prototype">
      <div className="agent-openui__drill" role="group" aria-label="Pantallas del prototipo">
        {screens.map(({ title }, index) => (
          <Button
            key={title}
            size="sm"
            variant={title === selected.title ? 'secondary' : 'ghost'}
            aria-pressed={title === selected.title}
            onClick={() => setScreen(index)}
          >
            {title}
          </Button>
        ))}
      </div>
      <div className="agent-openui__drill" role="group" aria-label="Controles de vista previa">
        <Button size="sm" variant="ghost" aria-pressed={narrow} onClick={() => setNarrow(!narrow)}>
          Vista estrecha
        </Button>
        {source && <CopyButton text={source} label="Copiar especificación" className="!opacity-100" />}
      </div>
      <section className="agent-openui agent-openui__preview" data-narrow={narrow} aria-label={selected.title}>
        <OpenUiDashboardTiles key={selected.title} widgets={selected.widgets} expanded={expanded} />
        <SimulatedChoice key={selected.title + ':demo'} choices={selected.choices} />
      </section>
      <footer className="agent-openui__source">
        Vista previa local. No ejecuta herramientas ni modifica tus datos.
      </footer>
    </div>
  );
}
