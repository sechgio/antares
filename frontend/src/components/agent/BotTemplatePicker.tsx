import { useState } from 'react';
import { Check, Search } from 'lucide-react';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { BotAvatar } from './AgentAvatar';
import { BOT_TEMPLATES, type BotTemplate } from './botTemplates';
import type { AgentProfile } from '../../api/agentApi';
import { PortableWorkflowImport } from './PortableWorkflowTemplate';

function templateResults(query: string, selected: string) {
  const normalizedQuery = query.trim().toLowerCase();
  const results = BOT_TEMPLATES.filter((item) =>
    `${item.name} ${item.category} ${item.description}`.toLowerCase().includes(normalizedQuery),
  ).sort((a, b) => a.category.localeCompare(b.category, 'es'));
  const groups = new Map<string, BotTemplate[]>();
  for (const item of results) {
    const group = groups.get(item.category) ?? [];
    group.push(item);
    groups.set(item.category, group);
  }
  const current = results.find((item) => item.name === selected) ?? results[0];
  return { groups, current };
}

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
  const { groups, current } = templateResults(query, selected);

  return (
    <>
      <div className="shrink-0 border-b border-[var(--border-subtle)] px-4 pb-4 sm:px-6">
        <div className="relative max-w-md">
          <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Buscar plantillas"
            placeholder="Buscar por nombre o categoría…"
            className="w-full pl-9"
          />
        </div>
      </div>
      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto md:grid md:grid-cols-[minmax(0,1fr)_minmax(290px,32%)] md:overflow-hidden">
        <div className="custom-scrollbar min-h-0 max-h-60 overflow-y-auto px-4 py-4 sm:px-6 md:max-h-none">
          {current ? (
            <div className="gap-4 lg:columns-2">
              {Array.from(groups, ([category, items]) => (
                <section key={category} aria-label={category} className="mb-4 break-inside-avoid last:mb-0">
                  <h3 className="border-b border-[var(--border-subtle)] px-2 pb-2 text-sm font-semibold text-[var(--text-secondary)]">
                    {category}
                  </h3>
                  <ul className="mt-1 space-y-0.5">
                    {items.map((item) => (
                      <li key={item.name}>
                        <Button
                          variant="none"
                          size="none"
                          aria-pressed={current === item}
                          className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-base font-medium leading-snug hover:bg-[var(--bg-surface)] aria-pressed:bg-[var(--bg-elevated)]"
                          onClick={() => setSelected(item.name)}
                        >
                          <BotAvatar seed={item.name} color={item.color} name="" size={28} />
                          <span className="min-w-0 flex-1">{item.name}</span>
                          {current === item && <Check size={14} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          ) : (
            <p role="status" className="text-sm text-[var(--text-secondary)]">
              No se encontraron plantillas.
            </p>
          )}
        </div>
        <aside className="custom-scrollbar min-h-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-4 sm:px-6 md:overflow-y-auto md:border-l md:border-t-0">
          {current && (
            <div className="text-base leading-relaxed">
              <div className="flex items-center gap-3">
                <BotAvatar seed={current.name} color={current.color} name="" size={40} />
                <div className="min-w-0">
                  <p className="text-xs text-[var(--text-secondary)]">{current.category}</p>
                  <h3 className="text-md font-semibold leading-snug">{current.name}</h3>
                </div>
              </div>
              <p className="mt-3 text-[var(--text-primary)]">{current.description}</p>
              <p className="mt-2 text-[var(--text-secondary)]">{current.instructions}</p>
            </div>
          )}
          <PortableWorkflowImport onImported={onImported} />
        </aside>
      </div>
      <footer className="flex shrink-0 justify-end gap-2 border-t border-[var(--border-subtle)] px-4 py-3 sm:px-6 sm:py-4">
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
