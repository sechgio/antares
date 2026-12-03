import { useEffect, useState, type ReactNode } from 'react';
import { AlertCircle, Check, ChevronRight, Copy, ExternalLink, LoaderCircle, X } from 'lucide-react';
import type { ConnectionProviderSpec } from '../../api/connectionsApi';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { ProviderIcon } from './connectionIcons';
import McpToolPermissions from './McpToolPermissions';

/** Cómo terminó el último inicio de sesión lanzado desde Complementos. */
export type ConnectOutcome = { kind: 'done' } | { kind: 'failed'; error: string };

interface Props {
  provider: ConnectionProviderSpec;
  outcome?: ConnectOutcome | null;
  onDismissOutcome?: () => void;
  connecting: boolean;
  /** Página de autorización abierta en el navegador, para volver a abrirla mientras se espera. */
  authUrl?: string | null;
  onConnect: (p: ConnectionProviderSpec, enableMail?: boolean) => void;
  onDisableMail?: (p: ConnectionProviderSpec) => void;
  onCancel: (p: ConnectionProviderSpec) => void;
  onDisconnect: (p: ConnectionProviderSpec) => void;
  onSaveCreds: (
    p: ConnectionProviderSpec,
    creds: { clientId: string; clientSecret: string },
  ) => Promise<boolean>;
  onClose: () => void;
}

const EYEBROW = 'text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]';
const ATTENTION_STATES = new Set(['missing_scopes', 'reauth_required', 'unavailable']);

type Badge = 'connected' | 'waiting' | 'attention' | null;

function LogoBadge({ kind }: { kind: Badge }) {
  if (!kind) return null;
  return (
    <span className="absolute -bottom-1 -right-1 flex size-5 items-center justify-center rounded-full bg-[var(--bg-base)]">
      {kind === 'waiting' ? (
        <LoaderCircle size={14} className="animate-spin text-[var(--text-primary)]" />
      ) : kind === 'connected' ? (
        <span className="flex size-4 items-center justify-center rounded-full bg-[var(--accent-green)] text-[var(--bg-base)]">
          <Check size={10} strokeWidth={3} />
        </span>
      ) : (
        <AlertCircle size={16} className="text-[var(--accent-yellow)]" />
      )}
    </span>
  );
}

function Note({ tone = 'muted', children }: { tone?: 'muted' | 'attention'; children: ReactNode }) {
  return (
    <p
      role={tone === 'attention' ? 'status' : undefined}
      className={`rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
        tone === 'attention'
          ? 'bg-[color:color-mix(in_srgb,var(--accent-yellow)_10%,transparent)] text-[var(--accent-yellow)]'
          : 'bg-[var(--bg-input)] text-[var(--text-secondary)]'
      }`}
    >
      {children}
    </p>
  );
}

function Disclosure({ title, defaultOpen = false, children }: { title: string; defaultOpen?: boolean; children: ReactNode }) {
  return (
    <details open={defaultOpen} className="group border-t border-[var(--border-subtle)] pt-3">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} className="transition-transform duration-150 group-open:rotate-90" aria-hidden />
        {title}
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

function RedirectRow({ value, onCopy, copied }: { value: string; onCopy: () => void; copied: boolean }) {
  return (
    <div>
      <p className="mb-1 text-xs text-[var(--text-muted)]">Dirección de retorno (Redirect URI)</p>
      <div className="flex items-center gap-1.5 rounded-lg bg-[var(--bg-input)] py-1.5 pl-3 pr-1.5">
        <code className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--text-primary)]">{value}</code>
        <button
          type="button"
          onClick={onCopy}
          aria-label="Copiar dirección de retorno"
          className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          {copied ? <Check size={14} className="text-[var(--accent-green)]" /> : <Copy size={14} />}
        </button>
      </div>
    </div>
  );
}

function ScopeChips({ p }: { p: ConnectionProviderSpec }) {
  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        {p.scopes.map((s) => (
          <code key={s} className="rounded-md bg-[var(--bg-input)] px-1.5 py-0.5 font-mono text-2xs text-[var(--text-secondary)]">
            {s}
          </code>
        ))}
      </div>
      {p.connected && p.scope && p.scope !== p.scopes.join(' ') && (
        <p className="mt-2 truncate text-xs text-[var(--text-muted)]" title={p.scope}>Concedidos: {p.scope}</p>
      )}
    </>
  );
}

function OutcomeNotice({ p, outcome, connecting, onDismiss, onRetry, onClose }: {
  p: ConnectionProviderSpec;
  outcome?: ConnectOutcome | null;
  connecting: boolean;
  onDismiss?: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  return (
    <>
      {outcome?.kind === 'done' && p.connected && (
        <div className="rounded-xl bg-[color:color-mix(in_srgb,var(--accent-green)_10%,transparent)] px-4 py-4 text-center" role="status">
          <p className="text-base font-medium text-[var(--text-primary)]">{p.label} está conectado</p>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">El agente puede usar sus herramientas desde su siguiente turno.</p>
          <Button size="sm" className="mt-3.5" onClick={onClose}>Listo</Button>
        </div>
      )}
      {outcome?.kind === 'failed' && !connecting && !p.connected && (
        <div className="rounded-xl border border-[color:color-mix(in_srgb,var(--accent-red)_35%,transparent)] px-4 py-4 text-center" role="alert">
          <p className="text-base font-medium text-[var(--text-primary)]">No se pudo conectar {p.label}</p>
          <p className="mt-1 break-words text-sm text-[var(--text-secondary)]">{outcome.error}</p>
          <div className="mt-3.5 flex justify-center gap-2">
            <Button size="sm" variant="ghost" onClick={onDismiss}>Cerrar aviso</Button>
            {p.configured && <Button size="sm" onClick={onRetry}>Reintentar</Button>}
          </div>
        </div>
      )}
    </>
  );
}

function ConnectedActions({ p, onConnect, onDisableMail, onDisconnect }: Pick<Props, 'onConnect' | 'onDisableMail' | 'onDisconnect'> & {
  p: ConnectionProviderSpec;
}) {
  return (
    <>
      {p.mail_enabled !== undefined && (
        <Button size="sm" variant="secondary" className="w-full"
          onClick={() => p.mail_enabled ? onDisableMail?.(p) : onConnect(p, true)}>
          {p.mail_enabled ? 'Desactivar borradores y envío' : 'Activar borradores y envío'}
        </Button>
      )}
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" className="flex-1" onClick={() => onConnect(p)}>Volver a autorizar</Button>
        <Button size="sm" variant="ghost" className="flex-1 !text-[var(--accent-red)]" onClick={() => onDisconnect(p)}>
          Desconectar
        </Button>
      </div>
      {p.expiry_date && (
        <p className="text-xs text-[var(--text-muted)]">El token caduca el {new Date(p.expiry_date).toLocaleString('es')}</p>
      )}
    </>
  );
}

export default function ConnectionDetail({
  provider: p,
  connecting,
  authUrl,
  outcome,
  onDismissOutcome,
  onConnect,
  onDisableMail,
  onCancel,
  onDisconnect,
  onSaveCreds,
  onClose,
}: Props) {
  const { addToast } = useToast();
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const raf = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    setClientId('');
    setClientSecret('');
    setCopied(false);
  }, [p.id]);

  const copyRedirect = async () => {
    try {
      await navigator.clipboard.writeText(p.redirect_hint);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      addToast({ message: 'No se pudo copiar la dirección de retorno', type: 'error' });
    }
  };

  // Sin credenciales todavía, guardar es el paso previo a conectar: el mismo botón hace las dos cosas.
  const persist = async (then: () => void) => {
    if (!(await onSaveCreds(p, { clientId, clientSecret }))) return;
    setClientId('');
    setClientSecret('');
    then();
  };

  const save = async (then: () => void) => {
    if (!clientId.trim()) {
      addToast({ message: 'Introduce el Client ID de tu app', type: 'error' });
      return;
    }
    setSaving(true);
    try {
      await persist(then);
    } finally {
      setSaving(false);
    }
  };

  const openDocs = () => p.docs && window.open(p.docs, '_blank', 'noopener,noreferrer');
  const ownApp = !p.public_app;
  const attention = !p.connected && ATTENTION_STATES.has(p.state ?? '');
  const badge: Badge = connecting ? 'waiting' : p.connected ? 'connected' : attention ? 'attention' : null;
  const pendingPublicApp = !p.configured && ['google', 'microsoft'].includes(p.id);

  const credentialFields = (
    <div className="space-y-2">
      <Input
        value={clientId}
        onChange={(e) => setClientId(e.target.value)}
        placeholder={p.configured ? `Nuevo Client ID (actual: ${p.client_id_masked ?? 'guardado'})` : 'Client ID'}
        spellCheck={false}
        aria-label={`Client ID de ${p.label}`}
        className="w-full"
      />
      {p.requires_client_secret && (
        <Input
          type="password"
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
          placeholder="Client Secret"
          spellCheck={false}
          aria-label={`Client Secret de ${p.label}`}
          className="w-full"
        />
      )}
      <RedirectRow value={p.redirect_hint} onCopy={() => void copyRedirect()} copied={copied} />
    </div>
  );

  return (
    <aside
      className={`absolute inset-y-0 right-0 z-10 flex w-[380px] max-w-full shrink-0 flex-col border-l border-[var(--border-medium)] bg-[var(--bg-base)] shadow-lg transition-transform duration-200 ease-out ${
        mounted ? 'translate-x-0' : 'translate-x-full'
      }`}
      aria-label={`Detalle de ${p.label}`}
    >
      <div className="flex justify-end px-3 pt-3">
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar detalle"
          className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <X size={16} />
        </button>
      </div>

      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        <header className="flex items-center gap-3.5">
          <span className="relative shrink-0">
            <ProviderIcon providerId={p.id} label={p.label} size={44} />
            <LogoBadge kind={badge} />
          </span>
          <div className="min-w-0">
            <h3 className="truncate text-md font-semibold text-[var(--text-primary)]">{p.label}</h3>
            <p className="mt-0.5 text-sm leading-snug text-[var(--text-secondary)]">
              {p.connected ? (p.account ? `Conectado como ${p.account}` : 'Conectado') : p.description}
            </p>
          </div>
        </header>

        <div className="mt-6 space-y-4">
          {p.agent_tools === 'none' && (
            <Note>{p.label} todavía no da herramientas al agente: la conexión solo guarda la autorización.</Note>
          )}

          <OutcomeNotice p={p} outcome={outcome} connecting={connecting} onDismiss={onDismissOutcome} onRetry={() => onConnect(p)} onClose={onClose} />

          {connecting ? (
            <div className="rounded-xl border border-[var(--border-subtle)] px-4 py-4 text-center" role="status">
              <p className="text-base font-medium text-[var(--text-primary)]">Termina en el navegador</p>
              <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
                Esperando autorización en el navegador… puedes seguir usando Antares; el estado se actualizará solo.
              </p>
              <div className="mt-4 flex justify-center gap-2">
                {authUrl && (
                  <Button size="sm" variant="secondary" onClick={() => window.open(authUrl, '_blank', 'noopener,noreferrer')}>
                    <ExternalLink size={13} />
                    Abrir de nuevo
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => onCancel(p)}>Cancelar conexión</Button>
              </div>
            </div>
          ) : p.connected ? (
            <ConnectedActions p={p} onConnect={onConnect} onDisableMail={onDisableMail} onDisconnect={onDisconnect} />
          ) : p.configured ? (
            <>
              {attention && p.status_message && <Note tone="attention">{p.status_message}</Note>}
              {p.mail_enabled && (
                <Button size="sm" variant="secondary" className="w-full" onClick={() => onDisableMail?.(p)}>
                  Desactivar borradores y envío
                </Button>
              )}
              <Button className="w-full" onClick={() => onConnect(p)}>Conectar con {p.label}</Button>
              <p className="text-center text-xs text-[var(--text-muted)]">
                Se abrirá el navegador para que inicies sesión en {p.label}.
              </p>
            </>
          ) : (
            <>
              <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
                {pendingPublicApp
                  ? `La aplicación pública de Antares para ${p.label} aún no está registrada. Mientras tanto puedes usar una app OAuth propia.`
                  : `${p.label} necesita una app OAuth propia. Créala una vez, registra la dirección de retorno y pega aquí sus datos; se guardan cifrados en este equipo.`}
              </p>
              {p.docs && (
                <button
                  type="button"
                  onClick={openDocs}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--accent-blue)] transition-colors hover:text-[var(--accent-primary-hover)]"
                >
                  Crear app en {p.label}
                  <ExternalLink size={13} />
                </button>
              )}
              {credentialFields}
              <Button className="w-full" disabled={saving || !clientId.trim()} onClick={() => void save(() => onConnect(p))}>
                {saving ? 'Guardando…' : 'Guardar y conectar'}
              </Button>
            </>
          )}
        </div>

        <div className="mt-6 space-y-3">
          <AgentToolsSection p={p} />
          {p.scopes.length > 0 && (
            <Disclosure title="Permisos solicitados">
              <ScopeChips p={p} />
            </Disclosure>
          )}
          {ownApp && p.configured && (
            <Disclosure title="Credenciales de la app">
              {credentialFields}
              <div className="mt-3 flex items-center justify-between gap-2">
                {p.docs ? (
                  <button type="button" onClick={openDocs} className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                    Panel de {p.label}
                    <ExternalLink size={12} />
                  </button>
                ) : <span />}
                <Button size="sm" variant="secondary" disabled={saving || !clientId.trim()} onClick={() => void save(() => {})}>
                  Actualizar credenciales
                </Button>
              </div>
            </Disclosure>
          )}
        </div>
      </div>
    </aside>
  );
}

// Las herramientas de un complemento MCP llegan de su servidor vinculado, que existe mientras está conectado.
function AgentToolsSection({ p }: { p: ConnectionProviderSpec }) {
  if (!p.connected || p.agent_tools !== 'mcp') return null;
  return (
    <section aria-label={`Herramientas de ${p.label}`} className="border-t border-[var(--border-subtle)] pt-3">
      <h4 className={`mb-1 ${EYEBROW}`}>Herramientas del agente</h4>
      <McpToolPermissions serverId={`app-${p.id}`} />
    </section>
  );
}
