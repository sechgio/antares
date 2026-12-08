import { useEffect, useRef, useState } from 'react';
import { Check, Code2, FolderOpen, Repeat, Search, Sparkles, type LucideIcon } from 'lucide-react';
import { onNotify } from '../../api';
import { agentApi, type AgentProfile } from '../../api/agentApi';
import { connectionsApi, type ConnectionProviderSpec } from '../../api/connectionsApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';
import { ProviderIcon } from '../connections/connectionIcons';
import {
  ONBOARDING_PURPOSES,
  ONBOARDING_TONE,
  onboardingUserMarkdown,
  type OnboardingJob,
  type OnboardingPurpose,
} from './onboardingCatalog';

const PURPOSE_ICONS: Record<OnboardingPurpose['id'], LucideIcon> = {
  code: Code2,
  docs: FolderOpen,
  research: Search,
  automate: Repeat,
  other: Sparkles,
};

type Step = 'purpose' | 'job' | 'apps';

const CHOICE =
  'flex w-full items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3 text-left ' +
  'hover:border-[var(--border-control)] aria-pressed:border-[var(--accent-primary)] aria-pressed:bg-[var(--bg-input)]';

function useSuggestedApps(ids: string[]) {
  const [apps, setApps] = useState<ConnectionProviderSpec[] | null>(null);
  const key = ids.join(',');
  useEffect(() => {
    if (!key) {
      setApps([]);
      return;
    }
    let alive = true;
    const wanted = key.split(',');
    const load = () =>
      void connectionsApi
        .connectionsProviders()
        .then((res) => {
          if (!alive) return;
          const byId = new Map(res.providers.filter((p) => p.agent_tools !== 'none').map((p) => [p.id, p]));
          setApps(wanted.flatMap((id) => byId.get(id) ?? []));
        })
        .catch(() => alive && setApps([]));
    load();
    const off = onNotify((method) => {
      if (method === 'connections.changed') load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [key]);
  return apps;
}

type Progress = { step: Step; purpose: OnboardingPurpose['id'] | null; job: string | null; custom: string };
const EMPTY_PROGRESS: Progress = { step: 'purpose', purpose: null, job: null, custom: '' };
const progressKey = (id: string) => `agent:onboarding:${id}`;
const SHORTCUTS = [...'ABCDEFGHIJ'];
const GENERAL_JOB: OnboardingJob = { name: 'Asistente general', description: '', starter: '' };
const GENERAL_PURPOSE = 'Uso general';

// Conectar una app abre otro módulo y desmonta esta vista: el avance se guarda para retomarlo al volver.
function readProgress(id: string): Progress {
  try {
    const raw = sessionStorage.getItem(progressKey(id));
    return raw ? { ...EMPTY_PROGRESS, ...(JSON.parse(raw) as Partial<Progress>) } : EMPTY_PROGRESS;
  } catch {
    return EMPTY_PROGRESS;
  }
}

function writeProgress(id: string, progress: Progress | null) {
  try {
    if (progress) sessionStorage.setItem(progressKey(id), JSON.stringify(progress));
    else sessionStorage.removeItem(progressKey(id));
  } catch {
    // Sin almacenamiento solo se pierde el avance al cambiar de módulo.
  }
}

// Bienvenida de un agente nuevo: elige para qué lo usarás y un trabajo concreto, conecta lo que falte y guarda.
// Nombre, tono, idioma y zona horaria se deducen; no se pregunta nada que el sistema ya sepa.
export default function AgentOnboarding({
  profile,
  onOpenConnection,
  onDone,
}: {
  profile: AgentProfile;
  onOpenConnection?: (provider: string) => void;
  onDone: (profile: AgentProfile) => void;
}) {
  const [progress, setProgress] = useState(() => readProgress(profile.id));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  const { step, custom } = progress;
  const purpose = ONBOARDING_PURPOSES.find((item) => item.id === progress.purpose) ?? null;
  const job = purpose?.jobs.find((item) => item.name === progress.job) ?? null;
  const apps = useSuggestedApps(purpose?.apps ?? []);
  const missingApps = (apps ?? []).filter((app) => !app.connected);
  const isOther = purpose?.id === 'other';
  const customJob: OnboardingJob | null = custom.trim()
    ? { name: custom.trim().slice(0, 160), description: '', starter: '' }
    : null;
  const chosen = isOther ? customJob : job;
  const showsApps = step === 'apps' || (!isOther && missingApps.length > 0);
  const total = purpose && !showsApps ? 2 : 3;
  const position = step === 'purpose' ? 1 : step === 'job' ? 2 : 3;

  const update = (patch: Partial<Progress>) =>
    setProgress((current) => {
      const next = { ...current, ...patch };
      writeProgress(profile.id, next);
      return next;
    });

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  const save = async (selected: OnboardingJob | null, purposeLabel = isOther ? selected?.name : purpose?.label) => {
    if (!selected || !purposeLabel || saving) return;
    setSaving(true);
    setError('');
    try {
      const { profile: saved } = await agentApi.agentProfileOnboard({
        id: profile.id,
        identity: { name: profile.name, role: selected.name, tone: ONBOARDING_TONE },
        user: onboardingUserMarkdown(purposeLabel),
        ...(selected.description ? { description: selected.description } : {}),
        ...(selected.starter ? { starter: selected.starter } : {}),
      });
      writeProgress(profile.id, null);
      onDone(saved);
    } catch (err) {
      setError(errorMessage(err, 'No se pudo guardar la presentación'));
      setSaving(false);
    }
  };

  const proceed = (selected: OnboardingJob | null) => {
    if (!selected) return;
    if (!isOther && missingApps.length > 0) update({ step: 'apps' });
    else void save(selected);
  };

  const choices =
    step === 'purpose' ? ONBOARDING_PURPOSES.length : step === 'job' && !isOther ? (purpose?.jobs.length ?? 0) : 0;
  const choose = (index: number) => {
    if (step === 'purpose') {
      const item = ONBOARDING_PURPOSES[index];
      update({ purpose: item.id, job: purpose?.id === item.id ? progress.job : null, step: 'job' });
    } else if (purpose && !isOther) {
      const item = purpose.jobs[index];
      update({ job: item.name });
      proceed(item);
    }
  };
  const shortcut = (index: number, selected: boolean) =>
    selected ? (
      <Check size={16} aria-hidden className="mt-1 shrink-0 text-[var(--accent-primary)]" />
    ) : (
      <kbd aria-hidden="true" className="agent-panel__key mt-0.5 shrink-0">
        {SHORTCUTS[index]}
      </kbd>
    );

  const heading = (text: string) => (
    <h2
      ref={headingRef}
      tabIndex={-1}
      className="text-center text-xl font-medium tracking-tight text-[var(--text-primary)] outline-none"
    >
      {text}
    </h2>
  );

  return (
    <section
      aria-label={`Presentación de ${profile.name}`}
      className="mx-auto w-full max-w-[560px] text-left"
      onKeyDown={(event) => {
        if (saving || event.repeat || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey)
          return;
        if (event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable]')) return;
        const index = SHORTCUTS.indexOf(event.key.toUpperCase());
        if (index < 0 || index >= choices) return;
        event.preventDefault();
        choose(index);
      }}
    >
      <div
        role="progressbar"
        aria-label="Avance de la presentación"
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={position}
        aria-valuetext={`Paso ${position} de ${total}`}
        className="mx-auto mb-4 flex w-24 gap-1"
      >
        {Array.from({ length: total }, (_, index) => (
          <span
            key={index}
            className={`h-1 flex-1 rounded-full transition-colors duration-200 ${index < position ? 'bg-[var(--accent-primary)]' : 'bg-[var(--border-subtle)]'}`}
          />
        ))}
      </div>

      {step === 'purpose' && (
        <>
          {heading(`¿Para qué usarás a ${profile.name}?`)}
          <p className="mt-2 text-center text-base text-[var(--text-secondary)]">
            Elige un punto de partida. Podrás cambiarlo cuando quieras.
          </p>
          <div className="mt-5 grid gap-2">
            {ONBOARDING_PURPOSES.map((item, index) => {
              const Icon = PURPOSE_ICONS[item.id];
              return (
                <Button
                  key={item.id}
                  variant="none"
                  size="none"
                  aria-pressed={purpose?.id === item.id}
                  aria-keyshortcuts={SHORTCUTS[index]}
                  disabled={saving}
                  className={CHOICE}
                  onClick={() => choose(index)}
                >
                  <Icon size={20} aria-hidden className="mt-0.5 shrink-0 text-[var(--text-secondary)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-base font-medium text-[var(--text-primary)]">{item.label}</span>
                    <span className="block text-sm text-[var(--text-muted)]">{item.description}</span>
                  </span>
                  {shortcut(index, purpose?.id === item.id)}
                </Button>
              );
            })}
          </div>
          <p className="mt-4 text-center">
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              pending={saving}
              pendingLabel="Guardando…"
              onClick={() => void save(GENERAL_JOB, GENERAL_PURPOSE)}
            >
              Saltar y empezar a conversar
            </Button>
          </p>
        </>
      )}

      {step === 'job' && purpose && (
        <>
          {heading(isOther ? `¿Qué tarea quieres delegar a ${profile.name}?` : `Dale un trabajo a ${profile.name}`)}
          {isOther ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                proceed(customJob);
              }}
            >
              <Textarea
                autoFocus
                aria-label="Tarea que quieres delegar"
                value={custom}
                maxLength={160}
                rows={3}
                placeholder="Por ejemplo: preparar cada lunes el reporte de avance de obra"
                onChange={(e) => update({ custom: e.target.value })}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }}
                className="mt-5 w-full"
              />
            </form>
          ) : (
            <>
              <p className="mt-2 text-center text-base text-[var(--text-secondary)]">
                Será su especialidad. Tendrás el primer encargo listo para enviar.
              </p>
              <div className="mt-5 grid gap-2">
                {purpose.jobs.map((item, index) => {
                  const selected = job?.name === item.name;
                  return (
                    <Button
                      key={item.name}
                      variant="none"
                      size="none"
                      aria-pressed={selected}
                      aria-keyshortcuts={SHORTCUTS[index]}
                      disabled={saving}
                      className={CHOICE}
                      onClick={() => choose(index)}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-base font-medium text-[var(--text-primary)]">{item.name}</span>
                        <span className="block text-sm text-[var(--text-muted)]">{item.description}</span>
                      </span>
                      {shortcut(index, selected)}
                    </Button>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      {step === 'apps' && (
        <>
          {heading('Conecta tus apps')}
          <p className="mt-2 text-center text-base text-[var(--text-secondary)]">
            {profile.name} podrá usarlas para este trabajo. Puedes hacerlo más tarde.
          </p>
          <ul className="mt-5 grid gap-2">
            {(apps ?? []).map((app) => (
              <li
                key={app.id}
                className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5"
              >
                <ProviderIcon providerId={app.id} label={app.label} size={32} />
                <span className="min-w-0 flex-1 truncate text-base text-[var(--text-primary)]">{app.label}</span>
                {app.connected ? (
                  <span className="flex items-center gap-1 text-sm text-[var(--text-muted)]">
                    <Check size={14} aria-hidden /> Conectada
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!onOpenConnection}
                    onClick={() => onOpenConnection?.(app.id)}
                    pending={app.state === 'connecting'}
                    pendingLabel="Conectando…"
                  >
                    Conectar
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {error && (
        <p role="alert" className="mt-3 text-center text-sm text-[var(--accent-red)]">
          {error}
        </p>
      )}

      {step !== 'purpose' && (
        <footer className="mt-5 flex items-center justify-between gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={() => update({ step: step === 'apps' ? 'job' : 'purpose' })}
          >
            Atrás
          </Button>
          {step === 'apps' || isOther ? (
            <Button
              size="sm"
              disabled={!chosen || saving}
              pending={saving}
              pendingLabel="Guardando…"
              onClick={() => (step === 'apps' ? void save(chosen) : proceed(customJob))}
            >
              {step === 'apps' ? (missingApps.length === 0 ? 'Continuar' : 'Omitir por ahora') : 'Siguiente'}
            </Button>
          ) : (
            saving && (
              <span role="status" className="text-sm text-[var(--text-muted)]">
                Guardando…
              </span>
            )
          )}
        </footer>
      )}
    </section>
  );
}

function focusComposer() {
  const editor = document.querySelector<HTMLElement>('[aria-label="Mensaje para el agente"]');
  if (!editor) return;
  editor.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

// Cierre de la presentación: confirma la especialidad y señala el primer encargo que quedó en el cuadro de mensaje.
export function AgentWelcome({ profile }: { profile: AgentProfile }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);
  return (
    <section aria-label={`${profile.name} está listo`} className="mx-auto w-full max-w-[480px]">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-medium tracking-tight text-[var(--text-primary)] outline-none"
      >
        {profile.name} está listo
      </h2>
      <p className="mt-2 text-base leading-relaxed text-[var(--text-secondary)]">
        {profile.description || 'Pídele lo que necesites. Aprenderá de cómo trabajas.'}
      </p>
      {profile.starter ? (
        <>
          <p className="mt-4 text-sm text-[var(--text-muted)]">Dejé su primer encargo en el cuadro de mensaje:</p>
          <blockquote className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left text-base text-[var(--text-primary)]">
            {profile.starter}
          </blockquote>
          <Button size="sm" className="mt-4" onClick={focusComposer}>
            Completar y enviar
          </Button>
        </>
      ) : (
        <Button size="sm" className="mt-4" onClick={focusComposer}>
          Escribir el primer encargo
        </Button>
      )}
    </section>
  );
}
