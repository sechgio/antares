import type { Dispatch, KeyboardEvent, ReactNode, SetStateAction } from 'react';
import { X } from 'lucide-react';
import type { AgentModelRef } from '../../api/agentApi';
import type { AiProviderSpec } from '../../api/aiProvidersApi';
import Button from '../ui/Button';
import ModelPicker from './ModelPicker';

const NO_MODEL = { provider: '', model: '' };

export const CARD = 'divide-y divide-[var(--border-subtle)] rounded-xl bg-[var(--bg-base)] px-4';
export const HINT = 'text-xs leading-relaxed text-[var(--text-muted)]';

export const TABS = [
  { id: 'general', label: 'General' },
  { id: 'model', label: 'Modelo' },
  { id: 'memory', label: 'Memoria' },
  { id: 'permissions', label: 'Permisos' },
  { id: 'routines', label: 'Rutinas' },
] as const;
export type Tab = (typeof TABS)[number]['id'];

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="px-1 text-sm font-medium text-[var(--text-primary)]">{title}</h3>
      {children}
    </section>
  );
}

export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[52px] items-center justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <p className="text-base text-[var(--text-primary)]">{label}</p>
        {hint && <p className={HINT}>{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}

export function TabBar({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }) {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((tab) => tab.id === value);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: TABS.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const tab = TABS[(next + TABS.length) % TABS.length];
    onChange(tab.id);
    event.currentTarget.querySelector<HTMLElement>(`[data-tab="${tab.id}"]`)?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Secciones del agente"
      onKeyDown={move}
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border-subtle)] px-3 sm:px-5"
    >
      {TABS.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            data-tab={tab.id}
            id={`agent-tab-${tab.id}`}
            aria-selected={active}
            aria-controls={`agent-panel-${tab.id}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(tab.id)}
            className={`relative shrink-0 rounded-md px-2.5 pb-2.5 pt-1.5 text-sm font-medium transition-colors duration-150 max-sm:min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] ${
              active
                ? 'text-[var(--text-primary)] after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-full after:bg-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

export function ModelFallbacks({
  providers,
  fallbackModels,
  setFallbackModels,
  selectFallback,
  internalModel,
  setInternalModel,
}: {
  providers: AiProviderSpec[];
  fallbackModels: AgentModelRef[];
  setFallbackModels: Dispatch<SetStateAction<AgentModelRef[]>>;
  selectFallback: (next: AgentModelRef, index: number) => void;
  internalModel: AgentModelRef | null;
  setInternalModel: (next: AgentModelRef | null) => void;
}) {
  return (
    <>
      <div className="py-2.5">
        <p className="text-base text-[var(--text-primary)]">Respaldos</p>
        <p className={HINT}>Se prueban en orden si el proveedor falla.</p>
        <ol className="mt-1.5 space-y-0.5">
          {fallbackModels.map((ref, index) => (
            <li className="flex items-center gap-2" key={index}>
              <span className="w-4 text-sm tabular-nums text-[var(--text-muted)]">{index + 1}</span>
              <ModelPicker
                providers={providers}
                value={ref}
                label={`Modelo de respaldo ${index + 1}`}
                onChange={(next) => selectFallback(next, index)}
              />
              <Button
                variant="ghost"
                size="none"
                className="ml-auto p-1.5"
                aria-label={`Quitar respaldo ${index + 1}`}
                onClick={() => setFallbackModels((items) => items.filter((_, i) => i !== index))}
              >
                <X size={14} aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ol>
        {providers.length > 0 && fallbackModels.length < 3 && (
          <ModelPicker
            providers={providers}
            value={NO_MODEL}
            placeholder="Agregar respaldo"
            label="Agregar respaldo"
            onChange={(next) => selectFallback(next, fallbackModels.length)}
          />
        )}
      </div>
      <Row label="Modelo interno" hint="Recuerdos, diario y resúmenes.">
        <ModelPicker
          providers={providers}
          value={internalModel ?? NO_MODEL}
          placeholder="Predeterminado"
          label="Elegir modelo interno"
          onChange={setInternalModel}
        />
        {internalModel && (
          <Button
            variant="ghost"
            size="none"
            className="p-1.5"
            aria-label="Quitar modelo interno"
            onClick={() => setInternalModel(null)}
          >
            <X size={14} aria-hidden="true" />
          </Button>
        )}
      </Row>
    </>
  );
}
