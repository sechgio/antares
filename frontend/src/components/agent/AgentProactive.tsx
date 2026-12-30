import { useEffect, useState } from 'react';
import { agentApi, type AgentProactiveSettings, type AgentProfile, type AgentTask } from '../../api/agentApi';
import { onNotify } from '../../api/core';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';

export function initialProactive(profile: AgentProfile | null): AgentProactiveSettings {
  return (
    profile?.proactive ?? {
      level: profile ? 'off' : 'light',
      brief_at: '07:00',
      quiet_start: '22:00',
      quiet_end: '07:00',
      checkin_minutes: 180,
    }
  );
}

export function AgentProactiveFields({
  settings,
  onChange,
}: {
  settings: AgentProactiveSettings;
  onChange: (settings: AgentProactiveSettings) => void;
}) {
  const times = [
    ['brief_at', 'Hora del resumen'],
    ['quiet_start', 'Silencio desde'],
    ['quiet_end', 'Silencio hasta'],
  ] as const;
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 px-1 text-sm font-medium text-[var(--text-primary)]">Modo proactivo</legend>
      <div className="space-y-3 rounded-xl bg-[var(--bg-base)] p-4">
        <SegmentedControl
          aria-label="Nivel proactivo"
          value={settings.level}
          onChange={(level) => onChange({ ...settings, level })}
          options={[
            { value: 'off', label: 'Apagado' },
            { value: 'light', label: 'Ligero' },
            { value: 'active', label: 'Activo' },
          ]}
        />
        {settings.level !== 'off' && (
          <p className="text-sm text-[var(--text-secondary)]">
            El resumen diario incluye la actividad de las últimas 24 horas, lo que terminó y lo que espera tu decisión.
          </p>
        )}
        {settings.level !== 'off' && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {times.map(([key, label]) => (
              <label key={key} className="grid min-w-0 gap-1.5 text-sm text-[var(--text-secondary)]">
                {label}
                <Input
                  type="time"
                  required
                  value={settings[key]}
                  className="min-w-0"
                  onChange={(e) => onChange({ ...settings, [key]: e.target.value })}
                />
              </label>
            ))}
            {settings.level === 'active' && (
              <label className="grid min-w-0 gap-1.5 text-sm text-[var(--text-secondary)]">
                Revisar cada (minutos)
                <Input
                  type="number"
                  required
                  min={1}
                  max={1440}
                  className="min-w-0"
                  value={settings.checkin_minutes || ''}
                  onChange={(e) => onChange({ ...settings, checkin_minutes: Number(e.target.value) })}
                />
              </label>
            )}
          </div>
        )}
      </div>
    </fieldset>
  );
}

export function AgentProactiveBudget() {
  const [turns, setTurns] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { addToast } = useToast();
  useEffect(() => {
    let live = true;
    agentApi
      .agentSettingsGet()
      .then((settings) => {
        if (live) setTurns(String(settings.proactive_daily_turns ?? 4));
      })
      .catch((error) => {
        if (live) addToast({ message: errorMessage(error, 'No se pudo cargar el presupuesto'), type: 'error' });
      });
    return () => {
      live = false;
    };
  }, [addToast]);
  return (
    <form
      className="my-2 flex flex-wrap items-end gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (turns === null || saving) return;
        setSaving(true);
        try {
          await agentApi.agentProactiveBudgetSet(Number(turns));
          addToast({ message: 'Presupuesto proactivo guardado', type: 'success' });
        } catch (error) {
          addToast({ message: errorMessage(error, 'No se pudo guardar el presupuesto'), type: 'error' });
        } finally {
          setSaving(false);
        }
      }}
    >
      <label className="grid gap-1 text-sm">
        Revisiones diarias entre todos los Bots
        <Input
          type="number"
          min={0}
          max={30}
          required
          disabled={turns === null || saving}
          className="w-24"
          value={turns ?? ''}
          onChange={(e) => setTurns(e.target.value)}
        />
      </label>
      <Button size="sm" type="submit" disabled={turns === null || saving}>
        Guardar presupuesto
      </Button>
    </form>
  );
}

export function AgentIdeaCard({ idea, onResolved }: { idea: AgentTask; onResolved: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const { addToast } = useToast();
  const resolve = async (accept: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await agentApi.agentIdeaResolve(idea.id, accept);
      onResolved(idea.id);
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo resolver la idea'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
      <p className="text-sm text-[var(--text-secondary)]">⟦Antares⟧ Idea</p>
      <p className="break-words text-base">{idea.content}</p>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" disabled={busy} onClick={() => void resolve(true)}>
          Hacerlo
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void resolve(false)}>
          Ahora no
        </Button>
      </div>
    </article>
  );
}

export function isProactiveEvent(
  method: string,
  params: unknown,
): params is {
  session_id: string;
  proactive: true;
  attention?: boolean;
} {
  return (
    method === 'agent.changed' &&
    !!params &&
    typeof params === 'object' &&
    'proactive' in params &&
    params.proactive === true &&
    'session_id' in params &&
    typeof params.session_id === 'string' &&
    (!('attention' in params) || typeof params.attention === 'boolean')
  );
}

export function AgentChatIdeas({
  sessionId,
  show,
  settings,
}: {
  sessionId: string;
  show: boolean;
  settings?: AgentProactiveSettings;
}) {
  return sessionId && show && settings ? <ChatIdeas sessionId={sessionId} /> : null;
}

function ChatIdeas({ sessionId }: { sessionId: string }) {
  const [loadFailed, setLoadFailed] = useState(false);
  const [ideas, setIdeas] = useState<AgentTask[]>([]);
  useEffect(() => {
    let live = true;
    let latest = 0;
    const load = async () => {
      const request = ++latest;
      try {
        const data = await agentApi.agentTasksList(sessionId);
        if (live && request === latest) {
          setIdeas(data.ideas ?? []);
          setLoadFailed(false);
        }
      } catch {
        if (live && request === latest) setLoadFailed(true);
      }
    };
    void load();
    const unsubscribe = onNotify((method, params) => {
      if (isProactiveEvent(method, params) && params.session_id === sessionId) void load();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [sessionId]);
  if (loadFailed) return <p role="alert">No se pudieron actualizar las sugerencias.</p>;
  if (!ideas.length) return null;
  return (
    <div className="space-y-2">
      {ideas.map((idea) => (
        <AgentIdeaCard
          key={idea.id}
          idea={idea}
          onResolved={(id) => setIdeas((items) => items.filter((item) => item.id !== id))}
        />
      ))}
    </div>
  );
}
