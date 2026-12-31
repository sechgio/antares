import { createContext, useContext, useState } from 'react';
import { agentApi, type AgentProfile, type AgentMessage, type AgentSession } from '../../api/agentApi';
import Button from '../ui/Button';
import {
  mergePreferences,
  preferences,
  preferenceRequest,
  preferenceText,
  type Preferences,
} from './responsePreferences';
import ResponseControls from './ResponseControls';

export const ResponseContext = createContext<{
  sessionId: string;
  agent?: AgentProfile | null;
  personal?: AgentProfile;
  saved: (profile: AgentProfile) => void;
} | null>(null);

export function responseScope(
  session: AgentSession | null,
  loaded: string,
  agent: AgentProfile | null,
  profiles: AgentProfile[],
  saved?: (profile: AgentProfile) => void,
) {
  if (!saved || !session || excludeFromCases(session, loaded)) return null;
  return { sessionId: session.id, agent, personal: profiles.find((item) => item.id === 'antares-personal'), saved };
}

export function LatestPreference({ messages, active = true }: { messages: AgentMessage[]; active?: boolean }) {
  const scope = useContext(ResponseContext);
  if (!active || (!scope?.personal && !scope?.agent) || scope.agent?.memory_scope === 'none') return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === 'user') return <PreferenceSuggestion key={message.id ?? message.ts} text={message.content} />;
  }
  return null;
}

export function excludeFromCases(session: AgentSession | null, loaded: string) {
  return !session || session.id !== loaded || Boolean(session.incognito || session.incognito_periods?.length);
}

const reasons = ['Demasiado larga', 'Demasiado corta', 'No respondió a lo que pedí', 'Otro motivo'];
const recommendations: Preferences[] = [{ length: 'breve' }, { length: 'detallada' }, { direct: true }, {}];

function PreferenceOffer({ suggestion, close }: { suggestion: Preferences; close: () => void }) {
  const context = useContext(ResponseContext);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [custom, customize] = useState('');
  if (!context) return null;
  const manual = !preferenceText(suggestion);
  const patch = manual ? preferences(custom) : suggestion;
  const label = preferenceText(patch);
  async function save(id: string, field: 'user' | 'soul') {
    setBusy(true);
    try {
      const profile = (await agentApi.agentProfilesList()).profiles.find((item) => item.id === id);
      if (!profile) throw new Error('Perfil no disponible');
      const { name, instructions, description, starter, tools } = profile;
      const value = mergePreferences(profile[field], patch);
      const result = await agentApi.agentProfileSave({
        id,
        name,
        instructions,
        description,
        starter,
        tools,
        [field]: value,
      });
      if (result.profile[field] !== value.trim()) throw new Error('No se pudo confirmar el cambio');
      context?.saved(result.profile);
      setStatus('Preferencia guardada');
    } catch {
      setStatus('No se pudo comprobar el cambio. Revisa las preferencias del agente.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 text-sm">
      {status ? (
        <p role="status">{status}</p>
      ) : (
        <>
          <p>¿Quieres guardar esta preferencia para futuras respuestas?</p>
          {manual ? (
            <ResponseControls value={custom} change={customize} />
          ) : (
            <p className="whitespace-pre-line">{label}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {context.personal && (
              <Button size="sm" disabled={busy || !label} onClick={() => void save('antares-personal', 'user')}>
                Guardar para mí
              </Button>
            )}
            {context.agent && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || !label}
                onClick={() => void save(context.agent!.id, 'soul')}
              >
                Guardar para este agente
              </Button>
            )}
          </div>
        </>
      )}
      <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
        {status ? 'Cerrar' : 'Ahora no'}
      </Button>
    </div>
  );
}

export function PreferenceSuggestion({ text }: { text: string }) {
  const [hidden, hide] = useState(false);
  const context = useContext(ResponseContext);
  const suggestion = preferenceRequest(text);
  if (!context || !suggestion || hidden) return null;
  const alreadySaved = [context.personal?.user, context.agent?.soul].some((value) => {
    const current = preferences(value);
    return Object.entries(suggestion).every(([key, choice]) => current[key as keyof Preferences] === choice);
  });
  if (alreadySaved) return null;
  return (
    <div className="rounded-xl border border-[var(--border-subtle)] p-3">
      <PreferenceOffer suggestion={suggestion} close={() => hide(true)} />
    </div>
  );
}

export function ResponseFeedback({ messageId, close }: { messageId: number; close: () => void }) {
  const context = useContext(ResponseContext);
  const key = 'antares.feedback.v1.' + context?.sessionId + '.' + messageId;
  const [selected, select] = useState(() => {
    try {
      return context ? reasons.indexOf(localStorage.getItem(key) ?? '') : -1;
    } catch {
      return -2;
    }
  });
  const [error, setError] = useState(selected === -2);
  if (!context) return null;
  const rate = (index: number) => {
    try {
      if (index < 0) localStorage.removeItem(key);
      else localStorage.setItem(key, reasons[index]);
      if (localStorage.getItem(key) !== (reasons[index] ?? null)) throw new Error('Valoración no guardada');
      select(index);
      setError(false);
    } catch {
      setError(true);
    }
  };
  return (
    <div
      role="group"
      aria-label="Valorar respuesta"
      className="mt-2 space-y-2 rounded-xl border border-[var(--border-subtle)] p-3 text-sm"
    >
      {selected < 0 ? (
        <>
          <p>La valoración se guarda solo en este equipo. No se envía al proveedor.</p>
          <div className="flex flex-wrap gap-1">
            {reasons.map((reason, i) => (
              <Button key={reason} size="sm" variant="secondary" onClick={() => rate(i)}>
                {reason}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={close}>
              Cancelar
            </Button>
          </div>
        </>
      ) : (
        <>
          <p role="status">Valoración guardada en este equipo · {reasons[selected]}</p>
          <PreferenceOffer suggestion={recommendations[selected]} close={close} />
          <Button size="sm" variant="ghost" onClick={() => rate(-1)}>
            Quitar valoración
          </Button>
        </>
      )}
      {error && <p role="alert">No se pudo guardar la valoración local.</p>}
    </div>
  );
}
