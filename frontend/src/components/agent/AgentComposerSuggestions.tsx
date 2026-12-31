import { Fragment } from 'react';
import { CornerDownLeft, Plug, Sparkles, AtSign, Command, Plus } from 'lucide-react';
import Button from '../ui/Button';
import { ProviderGlyph } from '../connections/connectionIcons';
import { BotAvatar } from './AgentAvatar';
import type { ComposerOption, useAgentComposerSuggestions } from './useAgentComposerSuggestions';

const groupNames = { bot: 'Bots · solo lectura', connector: 'Complementos', skill: 'Skills' };
const labels: Record<string, string> = { bot: 'Bots y conectores para mencionar', skill: 'Skills disponibles', add: 'Adjuntar o conectar' };

const groupName = (option: ComposerOption) => option.kind === 'entry' ? option.group : groupNames[option.kind];
const menuIcons: Record<string, typeof Plus> = { add: Plus, skill: Command, bot: AtSign };

export function AgentComposerSuggestions({
  suggestions,
}: {
  suggestions: ReturnType<typeof useAgentComposerSuggestions>;
}) {
  const { autocomplete, suggestionsRef, listboxId, optionId, pickSuggestion, skills } = suggestions;
  return (
    <>
      {autocomplete && (
        <div className="agent-command-palette absolute bottom-full left-0 z-20 mb-2 w-[min(440px,100%)] rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-surface)] p-1.5 shadow-lg">
          {autocomplete.id === 'skill' && (
            <p className="px-2.5 pb-1 pt-0.5 text-xs text-[var(--text-muted)]">
              Usar una skill · instrucciones, no permisos
            </p>
          )}
          <div
            ref={suggestionsRef}
            id={listboxId}
            role="listbox"
            aria-label={labels[autocomplete.id]}
            className="max-h-72 overflow-y-auto"
          >
            {autocomplete.options.map((option, index) => {
              const previous = autocomplete.options[index - 1];
              const group = groupName(option);
              const heading = previous && groupName(previous) === group ? null : group;
              const Icon = menuIcons[autocomplete.id];
              return (
                <Fragment key={optionId(option)}>
                  {heading && (
                    <p aria-hidden="true" className="px-2.5 pb-1 pt-1.5 text-xs text-[var(--text-muted)]">
                      {heading}
                    </p>
                  )}
                  <Button
                    id={optionId(option)}
                    role="option"
                    aria-selected={autocomplete.selected === option}
                    tabIndex={-1}
                    variant="none"
                    size="none"
                    className={`flex min-h-9 w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-input)] ${autocomplete.selected === option ? 'bg-[var(--bg-input)]' : ''}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pickSuggestion(option, autocomplete)}
                  >
                    {option.kind === 'entry' ? (
                      <>
                        <Icon size={16} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-base">{option.label}</span>
                          <span className="block truncate text-sm text-[var(--text-muted)]" title={option.detail}>{option.detail}</span>
                        </span>
                      </>
                    ) : option.kind === 'skill' ? (
                      <>
                        <span className="flex size-5 shrink-0 items-center justify-center text-[var(--text-secondary)]">
                          <Sparkles size={16} />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-base">
                          <span className="font-medium text-[var(--text-primary)]">/{option.skill.name}</span>
                          <span className="ml-2.5 text-[var(--text-muted)]">{option.skill.description}</span>
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="flex size-5 shrink-0 items-center justify-center text-[var(--text-secondary)]">
                          {option.kind === 'bot' ? (
                            <BotAvatar
                              seed={option.profile.id}
                              mascot={option.profile.mascot}
                              color={option.profile.color}
                              name={option.profile.name}
                              size={20}
                            />
                          ) : option.brand ? (
                            <ProviderGlyph providerId={option.brand} size={16} />
                          ) : (
                            <Plug size={16} />
                          )}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-base">
                          <span className="text-[var(--text-primary)]">
                            {option.kind === 'bot' ? option.profile.name : option.label}
                          </span>
                          <span className="ml-2 text-[var(--text-muted)]">
                            {option.kind === 'bot' ? option.profile.description || 'Agente guardado' : option.detail}
                          </span>
                        </span>
                      </>
                    )}
                    {autocomplete.selected === option && (
                      <kbd
                        aria-hidden="true"
                        className="flex size-5 shrink-0 items-center justify-center rounded-md bg-[var(--bg-base)] text-[var(--text-muted)]"
                      >
                        <CornerDownLeft size={12} />
                      </kbd>
                    )}
                  </Button>
                </Fragment>
              );
            })}
            {autocomplete.options.length === 0 && (
              <p className="px-2.5 py-1.5 text-sm text-[var(--text-secondary)]">
                {autocomplete.id !== 'skill'
                  ? 'No hay coincidencias. Continúa con tu mensaje.'
                  : skills === null
                    ? 'Cargando skills…'
                    : 'Sin skills coincidentes. Añádelas en Complementos o continúa con tu mensaje.'}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
