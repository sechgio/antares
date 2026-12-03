import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, KeyRound, Link2, X } from 'lucide-react';
import type { ConnectionProviderSpec } from '../../api/connectionsApi';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { ProviderIcon } from './connectionIcons';
import McpToolPermissions from './McpToolPermissions';

interface Props {
  provider: ConnectionProviderSpec;
  connecting: boolean;
  onConnect: (p: ConnectionProviderSpec, enableMail?: boolean) => void;
  onDisableMail?: (p: ConnectionProviderSpec) => void;
  onCancel: (p: ConnectionProviderSpec) => void;
  onDisconnect: (p: ConnectionProviderSpec) => void;
  onSaveCreds: (
    p: ConnectionProviderSpec,
    creds: { clientId: string; clientSecret: string },
  ) => Promise<void>;
  onClose: () => void;
}

function StatusPill({ p }: { p: ConnectionProviderSpec }) {
  if (p.connected) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[color:color-mix(in_srgb,var(--accent-green)_40%,transparent)] bg-[color:color-mix(in_srgb,var(--accent-green)_10%,transparent)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent-green)]">
        <Check size={12} />
        Conectada{p.account ? ` · ${p.account}` : ''}
      </span>
    );
  }
  if (p.configured) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[color:color-mix(in_srgb,var(--accent-yellow)_40%,transparent)] bg-[color:color-mix(in_srgb,var(--accent-yellow)_10%,transparent)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent-yellow)]">
        {p.state === 'missing_scopes' ? 'Faltan permisos' : p.state === 'reauth_required' ? 'Autorización vencida'
          : p.state === 'unavailable' ? 'Sin verificar' : p.state === 'connecting' ? 'Conectando…' : 'Lista para conectar'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 text-xs text-[var(--text-secondary)]">
      Sin credenciales
    </span>
  );
}

function NoAgentToolsNote({ p }: { p: ConnectionProviderSpec }) {
  if (p.agent_tools !== 'none') return null;
  return (
    <p className="rounded-lg bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-secondary)]">
      {p.label} todavía no da herramientas al agente: la conexión solo guarda la autorización.
    </p>
  );
}

// Las herramientas de un complemento MCP llegan de su servidor vinculado, que existe mientras está conectado.
function AgentToolsSection({ p }: { p: ConnectionProviderSpec }) {
  if (!p.connected || p.agent_tools !== 'mcp') return null;
  return (
    <section aria-label={`Herramientas de ${p.label}`} className="border-t border-[var(--border-subtle)] pt-4">
      <h4 className="mb-1 text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-secondary)]">
        Herramientas del agente
      </h4>
      <McpToolPermissions serverId={`app-${p.id}`} />
    </section>
  );
}

export default function ConnectionDetail({
  provider: p,
  connecting,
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

  const save = async () => {
    if (!clientId.trim()) {
      addToast({ message: 'Introduce el Client ID de tu app', type: 'error' });
      return;
    }
    setSaving(true);
    try {
      await onSaveCreds(p, { clientId, clientSecret });
      setClientId('');
      setClientSecret('');
    } finally {
      setSaving(false);
    }
  };

  return (
    <aside
      className={`absolute inset-y-0 right-0 z-10 flex w-[340px] shrink-0 flex-col border-l border-[var(--border-medium)] bg-[var(--bg-base)] shadow-lg transition-transform duration-200 ease-out ${
        mounted ? 'translate-x-0' : 'translate-x-full'
      }`}
      aria-label={`Detalle de ${p.label}`}
    >
      <header className="flex items-start gap-3 border-b border-[var(--border-subtle)] px-4 py-4">
        <ProviderIcon providerId={p.id} label={p.label} size={38} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-md font-semibold text-[var(--text-primary)]">{p.label}</h3>
            <StatusPill p={p} />
          </div>
          <p className="mt-0.5 text-sm leading-relaxed text-[var(--text-secondary)]">{p.description}</p>
        </div>
        <button
          onClick={onClose}
          aria-label="Cerrar detalle"
          className="rounded-md p-1 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <X size={16} />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {p.status_message && <p role="status" className="text-sm text-[var(--text-secondary)]">{p.status_message}</p>}
        <NoAgentToolsNote p={p} />
        {!!p.missing_scopes?.length && <p className="break-words text-sm text-[var(--text-secondary)]">Permisos pendientes: {p.missing_scopes.join(', ')}</p>}
        {!p.configured && ['google', 'microsoft'].includes(p.id) && <p className="text-sm text-[var(--text-secondary)]">
          La aplicación pública de Antares para este proveedor aún no está registrada. Esta conexión queda pendiente de ese registro.
        </p>}
        {!p.connected && !p.public_app && (
          <div className="space-y-2 text-sm leading-relaxed text-[var(--text-secondary)]">
            <p className="font-medium text-[var(--text-primary)]">1. Prepara la conexión</p>
            <p>La primera conexión necesita una aplicación registrada en {p.label}. Si no administras esta cuenta, pide al responsable los datos indicados abajo.</p>
            {p.docs && <Button variant="secondary" size="sm" onClick={() => window.open(p.docs, '_blank', 'noopener,noreferrer')}><ExternalLink size={12} /> Abrir panel de {p.label}</Button>}
          </div>
        )}
        <div>
          {(p.connected || p.mail_enabled) && p.mail_enabled !== undefined && (
            <Button size="sm" variant="secondary" className="mb-2 w-full" disabled={connecting}
              onClick={() => p.mail_enabled ? onDisableMail?.(p) : onConnect(p, true)}>
              {p.mail_enabled ? 'Desactivar borradores y envío' : 'Activar borradores y envío'}
            </Button>
          )}
          <Button size="sm" className="w-full" disabled={!p.configured || connecting} onClick={() => onConnect(p)}>
            <Link2 size={14} />
            {connecting ? 'Abriendo navegador…' : p.connected ? 'Volver a autorizar' : `Conectar con ${p.label}`}
          </Button>
          {connecting ? (
            <>
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]" role="status">
                Esperando autorización en el navegador… puedes seguir usando Antares; el estado se
                actualizará solo al completar.
              </p>
              <Button size="sm" variant="secondary" className="mt-2 w-full" onClick={() => onCancel(p)}>
                Cancelar conexión
              </Button>
            </>
          ) : p.connected && (
            <Button size="sm" variant="secondary" className="mt-2 w-full" onClick={() => onDisconnect(p)}>
              Desconectar
            </Button>
          )}
          {p.connected && p.expiry_date && (
            <p className="mt-2 text-xs text-[var(--text-secondary)]">
              El token caduca el {new Date(p.expiry_date).toLocaleString('es')}
            </p>
          )}
        </div>

        {!p.public_app && <div>
          <div className="mb-1.5 text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-secondary)]">
            2. Registra la dirección de retorno
          </div>
          <div className="flex items-center gap-1.5 rounded-lg bg-[var(--bg-input)] px-2.5 py-2">
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--text-primary)]">
              {p.redirect_hint}
            </code>
            <button
              onClick={() => void copyRedirect()}
              aria-label="Copiar dirección de retorno"
              className="rounded-sm p-1 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
            >
              {copied ? <Check size={14} className="text-[var(--accent-green)]" /> : <Copy size={14} />}
            </button>
          </div>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Copia esta dirección en el campo «Redirect URI» de la aplicación que registraste en {p.label}.
          </p>
        </div>}

        {p.scopes.length > 0 && (
          <details>
            <summary className="mb-1.5 cursor-pointer text-xs font-medium text-[var(--text-secondary)]">Ver permisos solicitados</summary>
            <div className="flex flex-wrap gap-1.5">
              {p.scopes.map((s) => (
                <code
                  key={s}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-2xs text-[var(--text-secondary)]"
                >
                  {s}
                </code>
              ))}
            </div>
            {p.connected && p.scope && p.scope !== p.scopes.join(' ') && (
              <p className="mt-1.5 truncate text-xs text-[var(--text-secondary)]">
                Concedidos: {p.scope}
              </p>
            )}
          </details>
        )}

        <AgentToolsSection p={p} />

        {!p.public_app && <div className="border-t border-[var(--border-subtle)] pt-4">
          <div className="mb-1 flex items-center justify-between">
            <div className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-secondary)]">
              3. Guarda los datos de la aplicación
            </div>
            {p.docs && (
              <button
                onClick={() => window.open(p.docs, '_blank', 'noopener,noreferrer')}
                className="inline-flex items-center gap-1 text-xs text-[var(--accent-blue)] transition-colors hover:text-[var(--accent-primary-hover)]"
              >
                <ExternalLink size={12} />
                Panel del proveedor
              </button>
            )}
          </div>
          <p className="mb-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            {p.configured
              ? `Client ID actual: ${p.client_id_masked ?? 'guardado'}`
              : 'Pega el identificador (Client ID) y, si se solicita, la clave secreta (Client Secret). Se guardan cifrados en este equipo.'}
          </p>
          <div className="space-y-2">
            <Input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder={p.configured ? 'Nuevo identificador (Client ID)' : 'Identificador de aplicación (Client ID)'}
              spellCheck={false}
              aria-label={`Client ID de ${p.label}`}
            />
            {p.requires_client_secret && (
              <Input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder="Clave secreta (Client Secret)"
                spellCheck={false}
                aria-label={`Client Secret de ${p.label}`}
              />
            )}
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => void save()}>
              <KeyRound size={14} />
              {p.configured ? 'Actualizar credenciales' : 'Guardar credenciales'}
            </Button>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">4. Pulsa «Conectar con {p.label}» arriba. Se abrirá el navegador para que inicies sesión y revises los permisos.</p>
          </div>
        </div>}
      </div>
    </aside>
  );
}
