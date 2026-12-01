import { Fragment } from 'react';
import { CornerDownLeft, Plug, Sparkles } from 'lucide-react';
import Button from '../ui/Button';
import { ProviderGlyph } from '../connections/connectionIcons';
import { BotAvatar } from './AgentAvatar';
import type { useAgentComposerSuggestions } from './useAgentComposerSuggestions';

export function AgentComposerSuggestions({
  suggestions,
}: {
  suggestions: ReturnType<typeof useAgentComposerSuggestions>;
}) {
  const { autocomplete, suggestionsRef, listboxId, optionId, pickSuggestion, skills } = suggestions;
  return (
    <>
      {autocomplete && (
        <div className="agent-command-palette absolute bottom-full left-0 z-20 mb-2 w-[min(440px,100%)] rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-surface)] p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.18),0_2px_6px_rgba(0,0,0,0.06)]">
          {autocomplete.id === 'skill' && (
            <p className="px-2.5 pb-1 pt-0.5 text-[11px] text-[var(--text-muted)]">
              Usar una skill · instrucciones, no permisos
            </p>
          )}
          <div
            ref={suggestionsRef}
            id={listboxId}
            role="listbox"
            aria-label={autocomplete.id === 'bot' ? 'Bots y conectores para mencionar' : 'Skills disponibles'}
            className="max-h-72 overflow-y-auto"
          >
            {autocomplete.options.map((option, index) => {
              const previous = autocomplete.options[index - 1];
              const heading =
                option.kind !== 'skill' && option.kind !== previous?.kind
                  ? option.kind === 'bot'
                    ? 'Bots · solo lectura'
                    : 'Complementos'
                  : null;
              return (
                <Fragment key={optionId(option)}>
                  {heading && (
                    <p aria-hidden="true" className="px-2.5 pb-1 pt-1.5 text-[11px] text-[var(--text-muted)]">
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
                    {option.kind === 'skill' ? (
                      <>
                        <span className="flex size-5 shrink-0 items-center justify-center text-[var(--text-secondary)]">
                          <Sparkles size={15} />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[13px]">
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
                            <Plug size={15} />
                          )}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[13px]">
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
                        <CornerDownLeft size={11} />
                      </kbd>
                    )}
                  </Button>
                </Fragment>
              );
            })}
            {autocomplete.options.length === 0 && (
              <p className="px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)]">
                {autocomplete.id === 'bot'
                  ? 'Sin bots ni conectores coincidentes. Continúa con tu mensaje.'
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
