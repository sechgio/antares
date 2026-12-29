import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Cpu, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { aiProvidersApi, type AiProviderSpec } from '../../api/aiProvidersApi';
import type { AgentModelRef } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import type { PopoverPosition } from '../../hooks/useAnchoredPopover';
import Button from '../ui/Button';
import { COMPOSER_PICKER, MENU_CHECK, MENU_ROW, usePickerPopover } from './composerMenu';

interface ModelPickerProps {
  providers: AiProviderSpec[];
  value: AgentModelRef;
  onChange: (next: AgentModelRef) => void;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
  label?: string;
  placeholder?: string;
}

interface ProviderModels {
  loading: boolean;
  models: string[];
  error: string | null;
}

interface MenuItem {
  provider: string;
  model: string;
  label: string;
  detail?: string;
}

const lastModelCounts = new Map<string, number>();
const MENU_HEIGHT = 420;
const MENU_WIDTH = 300;

function ModelSkeletons({ provider }: { provider: string }) {
  const visibleRows = Math.ceil(MENU_HEIGHT / 30);
  const count = Math.min(lastModelCounts.get(provider) || 2, visibleRows);
  return (
    <div aria-hidden="true">
      {Array.from({ length: count }, (_, row) => (
        <div key={row} className="py-1.5 pl-2 pr-7 text-sm">
          <div className="h-[1lh] animate-pulse rounded-sm bg-[var(--bg-input)]" />
        </div>
      ))}
    </div>
  );
}

function selectedModelLabel(provider: AiProviderSpec | undefined, model: string) {
  if (provider?.custom && (!model || model === provider.default_model)) return provider.label || model;
  return model;
}

function modelTriggerText(
  selectedProvider: AiProviderSpec | undefined,
  currentProvider: AiProviderSpec | undefined,
  model: string,
  compact: boolean,
  placeholder?: string,
) {
  const modelLabel = selectedModelLabel(selectedProvider, model) || placeholder || currentProvider?.default_model || 'Elegir modelo';
  const usesCustomLabel = selectedProvider?.custom && modelLabel === selectedProvider.label && modelLabel !== selectedProvider.default_model;
  const triggerLabel = compact && !usesCustomLabel
    ? modelLabel.slice(modelLabel.lastIndexOf('/') + 1) || modelLabel
    : modelLabel;
  const title = [...new Set([selectedProvider?.label ?? currentProvider?.label, model || modelLabel])].filter(Boolean).join(' · ');
  return { triggerLabel, title };
}

function modelMenuStyle(position: PopoverPosition | null, trigger: HTMLButtonElement | null): React.CSSProperties {
  return {
    top: position?.top ?? -9999,
    left: position?.left ?? -9999,
    width: position?.width ?? MENU_WIDTH,
    maxHeight: position?.maxHeight ?? MENU_HEIGHT,
    visibility: position ? 'visible' : 'hidden',
    transformOrigin: `${position && trigger && position.top < trigger.getBoundingClientRect().top ? 'bottom' : 'top'} left`,
  };
}

function providerSelection(providers: AiProviderSpec[], standard: AiProviderSpec[], id: string) {
  const selectedProvider = providers.find((item) => item.id === id);
  const currentProvider = standard.find((item) => item.id === id) ?? standard[0];
  const defaultProvider = selectedProvider?.custom ? currentProvider : selectedProvider ?? currentProvider;
  return { selectedProvider, currentProvider, defaultProvider };
}

function providerGroup(item: AiProviderSpec, models: ProviderModels | undefined, term: string, currentId?: string) {
  const needle = term.toLowerCase();
  const state = models ?? { loading: true, models: [], error: null };
  const unique = [...new Set(state.models)];
  const matches = needle ? unique.filter((model) => model.toLowerCase().includes(needle)) : unique;
  const entries: MenuItem[] = matches.map((model) => ({ provider: item.id, model, label: model }));
  if (term && item.id === currentId && !unique.includes(term)) {
    entries.push({ provider: item.id, model: term, label: `Usar «${term}»` });
  }
  return { id: item.id, label: item.label, state, entries, custom: false };
}

function emptyModelMessage(state: ProviderModels) {
  return state.error || (state.models.length === 0 ? 'Escribe el nombre exacto del modelo.' : 'Sin coincidencias.');
}

function ModelTriggerContent({ compact, label }: { compact: boolean; label: string }) {
  return <>
    {compact && <Cpu size={16} aria-hidden="true" />}
    {compact && <span className="agent-composer-option-name">Modelo</span>}
    <span className={compact ? 'agent-composer-option-detail' : 'truncate'}>{label}</span>
    <ChevronDown size={12} className={compact ? 'agent-composer-option-chevron' : 'shrink-0 opacity-60'} aria-hidden="true" />
  </>;
}

function ModelOptionContent({ item, compact, selected }: { item: MenuItem; compact: boolean; selected: boolean }) {
  return <>
    <span className="min-w-0 shrink truncate">{item.label}</span>
    {item.detail && <span className={compact ? 'sr-only' : 'min-w-0 flex-1 truncate text-xs text-[var(--text-muted)]'}>{item.detail}</span>}
    {selected && <Check size={14} className={compact ? MENU_CHECK : 'absolute right-2 top-1/2 shrink-0 -translate-y-1/2 text-[var(--text-secondary)]'} aria-hidden="true" />}
  </>;
}

export default function ModelPicker({ providers, value, onChange, disabled = false, compact = false, className, label, placeholder }: ModelPickerProps) {
  const { isOpen, position, triggerRef, popupRef, open, close, updatePosition, panelClassName, panelStyle } = usePickerPopover({
    ...(compact ? COMPOSER_PICKER : { estimatedWidth: MENU_WIDTH }),
    estimatedHeight: MENU_HEIGHT,
    align: 'start',
    gap: 6,
    maxHeightCap: MENU_HEIGHT,
  });
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [searchHeight, setSearchHeight] = useState<number>();
  const [models, setModels] = useState<Record<string, ProviderModels>>({});
  const [highlighted, setHighlighted] = useState(0);

  const standard = useMemo(() => providers.filter((item) => !item.custom), [providers]);
  const customs = useMemo(() => providers.filter((item) => item.custom), [providers]);
  const { selectedProvider, currentProvider, defaultProvider } = providerSelection(providers, standard, value.provider);

  const load = useCallback(async (id: string) => {
    setModels((prev) => ({ ...prev, [id]: { loading: true, models: prev[id]?.models ?? [], error: null } }));
    try {
      const { provider: status } = await aiProvidersApi.aiProviderStatus(id);
      lastModelCounts.set(id, new Set(status.models).size);
      setModels((prev) => ({
        ...prev,
        [id]: {
          loading: false,
          models: status.models ?? [],
          error: status.error ?? (status.reachable ? null : 'No se pudo consultar el proveedor; escribe el modelo a mano'),
        },
      }));
    } catch (err) {
      setModels((prev) => ({
        ...prev,
        [id]: { loading: false, models: [], error: errorMessage(err, 'No se pudieron consultar los modelos') },
      }));
    }
  }, []);

  useEffect(() => {
    if (isOpen) standard.forEach((item) => void load(item.id));
  }, [isOpen, standard, load]);

  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  const unavailable = disabled || providers.length === 0;
  useEffect(() => {
    if (unavailable) close();
  }, [unavailable, close]);

  const term = query.trim();
  const groups = useMemo(() => {
    const needle = term.toLowerCase();
    const listed = standard.map((item) => providerGroup(item, models[item.id], term, currentProvider?.id));
    const matchesNeedle = (entry: MenuItem) => !needle || entry.label.toLowerCase().includes(needle) || entry.model.toLowerCase().includes(needle);
    const configured: MenuItem[] = customs
      .map((item) => ({
        provider: item.id,
        model: item.default_model,
        label: item.label,
        detail: item.label === item.default_model ? undefined : item.default_model,
      }))
      .filter(matchesNeedle);
    const customGroup = { id: 'custom', label: 'Personalizados', state: { loading: false, models: [], error: null }, entries: configured, custom: true };
    return configured.length ? [...listed, customGroup] : listed;
  }, [standard, customs, models, term, currentProvider?.id]);
  const items = useMemo(() => groups.flatMap((group) => group.entries), [groups]);
  const loading = standard.some((item) => models[item.id]?.loading ?? true);
  const isSelected = (item: MenuItem) => item.provider === value.provider && item.model === value.model;
  const selectedIndex = items.findIndex(isSelected);

  const filtering = compact && !!query;
  useLayoutEffect(() => {
    if (isOpen && !filtering) updatePosition();
  }, [isOpen, items.length, loading, filtering, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    setHighlighted(query ? 0 : Math.max(0, selectedIndex));
  }, [isOpen, query, items.length, selectedIndex]);

  useEffect(() => {
    if (isOpen) document.getElementById(`${listId}-${highlighted}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [highlighted, isOpen, listId]);

  const choose = (nextProvider: string, model: string) => {
    onChange({ provider: nextProvider, model });
    close();
    triggerRef.current?.focus();
  };

  const openMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    setQuery('');
    setSearchHeight(undefined);
    open(event);
  };

  const handleSearchKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!items.length) return;
      setHighlighted((current) => (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const item = items[highlighted];
      if (item) choose(item.provider, item.model);
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      setHighlighted(event.key === 'Home' ? 0 : Math.max(0, items.length - 1));
    }
  };

  if (!compact && providers.length === 0) {
    return (
      <span className={`flex h-7 items-center rounded-md px-2 text-sm text-[var(--text-muted)] ${className ?? ''}`}>
        Sin proveedor IA
      </span>
    );
  }

  const { triggerLabel, title } = modelTriggerText(selectedProvider, currentProvider, value.model, compact, placeholder);
  let index = -1;

  return (
    <div className={className}>
      <Button
        ref={triggerRef}
        variant="none"
        size="none"
        disabled={unavailable}
        onClick={isOpen ? close : openMenu}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={isOpen ? `${listId}-dialog` : undefined}
        aria-label={label ?? 'Elegir proveedor y modelo'}
        aria-description={compact ? title : undefined}
        title={title}
        className={compact ? 'agent-composer-option' : `inline-flex h-7 max-w-full items-center gap-1 rounded-full px-2 text-sm transition-colors disabled:pointer-events-none disabled:opacity-50 ${
          isOpen
            ? 'bg-[var(--bg-input)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]'
        }`}
      >
        <ModelTriggerContent compact={compact} label={triggerLabel} />
      </Button>

      {isOpen && createPortal(
        <div
          ref={popupRef}
          id={`${listId}-dialog`}
          role="dialog"
          aria-label="Modelos disponibles"
          data-compact={compact || undefined}
          className={`agent-model-menu flex flex-col overflow-hidden ${compact ? panelClassName : 'agent-popover-in fixed z-menu-raised rounded-xl border border-[var(--border-medium)] bg-[var(--bg-elevated)] p-1 shadow-md'}`}
          style={compact ? { ...panelStyle, height: filtering ? searchHeight : undefined } : modelMenuStyle(position, triggerRef.current)}
          onMouseDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close();
              triggerRef.current?.focus();
            }
          }}
          onBlur={(event) => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)
              && !triggerRef.current?.contains(event.relatedTarget)) close();
          }}
        >
          <div className="agent-model-search mb-1 flex h-8 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-2 pb-1">
            {compact && <Search size={15} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />}
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => {
                if (compact && !query) setSearchHeight(popupRef.current?.offsetHeight);
                setQuery(event.target.value);
              }}
              onKeyDown={handleSearchKey}
              placeholder="Buscar modelo"
              spellCheck={false}
              aria-label="Buscar modelo"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={items[highlighted] ? `${listId}-${highlighted}` : undefined}
              className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
            />
            {loading && <Loader2 size={14} className="shrink-0 animate-spin text-[var(--text-muted)]" />}
            {compact && query && (
              <Button
                variant="none"
                size="none"
                className="flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                aria-label="Borrar búsqueda"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                <X size={14} aria-hidden="true" />
              </Button>
            )}
          </div>

          {!term && defaultProvider?.default_model && (
            <Button
              variant="none"
              size="none"
              aria-label={`Usar modelo predeterminado de ${defaultProvider.label}`}
              title={defaultProvider.default_model}
              onClick={() => choose(defaultProvider.id, defaultProvider.default_model)}
              className={compact ? MENU_ROW : 'flex items-baseline gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-[var(--bg-input)]'}
            >
              <span className="shrink-0 text-[var(--text-primary)]">Predeterminado</span>
              <span className="min-w-0 truncate text-xs text-[var(--text-muted)]">{defaultProvider.default_model}</span>
            </Button>
          )}

          <div role="listbox" id={listId} aria-label="Modelos" aria-busy={loading} className="agent-model-list custom-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            {compact && term && groups.length === 0 && (
              <p className="px-2 py-1 text-xs text-[var(--text-secondary)]">Sin coincidencias.</p>
            )}
            {groups.map(({ id, label, state, entries, custom }) => (
              <div key={id} role="group" aria-label={label} className="pt-1.5 first:pt-0">
                {(groups.length > 1 || (custom && !compact)) && (
                  <p className="truncate px-2 pb-0.5 pt-1 text-xs font-medium text-[var(--text-muted)]">{label}</p>
                )}
                {state.loading && state.models.length === 0 && <ModelSkeletons provider={id} />}
                {entries.map((item) => {
                  index += 1;
                  const itemIndex = index;
                  const selected = isSelected(item);
                  return (
                    <button
                      key={`${item.provider}:${item.model}:${item.label}`}
                      type="button"
                      role="option"
                      id={`${listId}-${itemIndex}`}
                      aria-selected={selected}
                      tabIndex={-1}
                      title={item.detail ? `${item.label} · ${item.detail}` : item.label}
                      onMouseMove={() => setHighlighted(itemIndex)}
                      onClick={() => choose(item.provider, item.model)}
                      className={`cursor-default select-none text-[var(--text-primary)] ${compact ? MENU_ROW : 'relative flex w-full items-baseline gap-2 rounded-lg py-1.5 pl-2 pr-7 text-left text-sm font-normal'} ${
                        itemIndex === highlighted ? 'bg-[var(--bg-input)]' : ''
                      }`}
                    >
                      <ModelOptionContent item={item} compact={compact} selected={selected} />
                    </button>
                  );
                })}
                {!custom && !state.loading && entries.length === 0 && (
                  <p className="px-2 py-1 text-xs leading-relaxed text-[var(--text-muted)]">
                    {emptyModelMessage(state)}
                  </p>
                )}
                {!custom && state.error && entries.length > 0 && (
                  <p className="px-2 py-1 text-xs leading-relaxed text-[var(--text-muted)]">{state.error}</p>
                )}
                {!custom && state.error && (
                  <button
                    type="button"
                    onClick={() => void load(id)}
                    className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                  >
                    <RefreshCw size={12} /> Reintentar
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
