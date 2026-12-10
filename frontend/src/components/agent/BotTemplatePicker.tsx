import { useState } from 'react';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { BotAvatar } from './AgentAvatar';
import { BOT_TEMPLATES, type BotTemplate } from './botTemplates';
import type { AgentProfile } from '../../api/agentApi';
import { PortableWorkflowImport } from './PortableWorkflowTemplate';

export default function BotTemplatePicker({
  onPick,
  onBack,
  onImported,
}: {
  onPick: (template: BotTemplate) => void;
  onBack: () => void;
  onImported: (profile: AgentProfile) => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const results = BOT_TEMPLATES.filter((item) =>
    `${item.name} ${item.category} ${item.description}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const current = results.find((item) => item.name === selected) ?? results[0];

  return (
    <>
      <div className="custom-scrollbar min-h-0 overflow-y-auto px-5 py-3">
        <Input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Buscar plantillas"
          placeholder="Buscar por nombre o categoría…"
          className="mb-3 w-full"
        />
        <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="grid content-start gap-1">
            {results.map((item) => (
              <Button
                key={item.name}
                variant="none"
                size="none"
                aria-pressed={current === item}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-base hover:bg-[var(--bg-input)] aria-pressed:bg-[var(--bg-input)]"
                onClick={() => setSelected(item.name)}
              >
                <BotAvatar seed={item.name} color={item.color} name="" size={32} />
                <span>
                  <span className="block leading-tight">{item.name}</span>
                  <span className="text-sm text-[var(--text-muted)]">{item.category}</span>
                </span>
              </Button>
            ))}
          </div>
          {current ? (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 text-base leading-relaxed">
              <h3 className="font-semibold">{current.name}</h3>
              <p className="mt-1 text-[var(--text-secondary)]">{current.description}</p>
              <p className="mt-3 text-[var(--text-secondary)]">{current.instructions}</p>
            </div>
          ) : (
            <p role="status" className="text-base text-[var(--text-muted)] sm:col-span-2">
              No se encontraron plantillas.
            </p>
          )}
        </div>
        <PortableWorkflowImport onImported={onImported} />
      </div>
      <footer className="flex shrink-0 justify-end gap-2 px-5 pb-5 pt-3">
        <Button size="sm" variant="ghost" onClick={onBack}>
          Volver
        </Button>
        <Button size="sm" disabled={!current} onClick={() => current && onPick(current)}>
          Usar plantilla
        </Button>
      </footer>
    </>
  );
}
