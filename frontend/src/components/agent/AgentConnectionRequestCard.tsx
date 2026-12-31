import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { onNotify } from '../../api';
import type { AgentToolCall } from '../../api/agentApi';
import { connectionsApi, type ConnectionProviderSpec } from '../../api/connectionsApi';
import { ProviderIcon } from '../connections/connectionIcons';
import { CATALOG_PILL, PILL_QUIET, PILL_SOLID } from '../complementos/catalogParts';

export type ConnectionRequest = { provider: string; label?: string; reason?: string; reauthorize?: boolean };

const CONNECTION_CODES = new Set([
  'connection_required',
  'connection_reauth_required',
  'connection_missing_scopes',
  'connection_unavailable',
]);

function parse(result: string | null | undefined): Record<string, unknown> | null {
  if (!result) return null;
  try {
    const value: unknown = JSON.parse(result);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const connectionRequests = new WeakMap<AgentToolCall, ConnectionRequest | null>();

export function readConnectionRequest(call: AgentToolCall): ConnectionRequest | null {
  let request = connectionRequests.get(call);
  if (request === undefined) {
    request = parseConnectionRequest(call);
    connectionRequests.set(call, request);
  }
  return request;
}

function parseConnectionRequest(call: AgentToolCall): ConnectionRequest | null {
  const result = parse(call.result);
  if (!result) return null;
  if (call.name === 'connection_request' && call.status === 'done') {
    const request = result.connection_request;
    if (!request || typeof request !== 'object') return null;
    const { provider, label, reason } = request as Record<string, unknown>;
    if (typeof provider !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(provider)) return null;
    return {
      provider,
      ...(typeof label === 'string' ? { label: label.slice(0, 60) } : {}),
      ...(typeof reason === 'string' && reason.trim() ? { reason: reason.slice(0, 200) } : {}),
    };
  }
  if (typeof result.code === 'string' && CONNECTION_CODES.has(result.code) && typeof result.provider === 'string') {
    if (!/^[a-z0-9_-]{1,64}$/.test(result.provider)) return null;
    const reauthorize = result.code === 'connection_reauth_required' || result.code === 'connection_missing_scopes';
    return {
      provider: result.provider,
      ...(reauthorize ? {
        reauthorize,
        ...(typeof result.error === 'string' ? { reason: result.error.slice(0, 200) } : {}),
      } : {}),
    };
  }
  return null;
}

export function AgentConnectionRequestCard({
  request,
  onOpen,
  onContinue,
}: {
  request: ConnectionRequest;
  onOpen: ((provider: string) => void) | undefined;
  onContinue: ((text: string) => void) | undefined;
}) {
  const [spec, setSpec] = useState<ConnectionProviderSpec | null>(null);
  const [continued, setContinued] = useState(false);
  const [renewed, setRenewed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    let latest = 0;
    const load = async () => {
      const id = ++latest;
      try {
        const res = await connectionsApi.connectionsProviders();
        if (!alive || latest !== id) return;
        setSpec(res.providers.find((p) => p.id === request.provider) ?? null);
        setFailed(false);
      } catch {
        if (alive && latest === id) setFailed(true);
      }
    };
    void load();
    const off = onNotify((method, params) => {
      if (method !== 'connections.changed' || !params || typeof params !== 'object') return;
      if ('provider' in params && params.provider && params.provider !== request.provider) return;
      if ('provider' in params && params.provider === request.provider && 'connected' in params && params.connected === true) {
        setRenewed(true);
      }
      void load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [request.provider, attempt]);

  const label = spec?.label ?? request.label ?? request.provider;
  if (failed) {
    return (
      <section role="alert">
        No se pudo comprobar la conexión con {label}.{' '}
        <button type="button" className={CATALOG_PILL} onClick={() => setAttempt((count) => count + 1)}>
          Reintentar
        </button>
      </section>
    );
  }
  const connected = spec?.connected === true && (!request.reauthorize || renewed);
  const waiting = spec?.state === 'connecting';
  const message = `Ya conecté ${label}. Continúa con la tarea.`;
  const continueTask = () => {
    setContinued(true);
    onContinue?.(message);
  };

  return (
    <section
      aria-label={`Conectar ${label}`}
      className="flex items-center gap-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3"
    >
      <ProviderIcon providerId={request.provider} label={label} size={36} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-base font-semibold text-[var(--text-primary)]">
          {connected ? `${label} conectado` : request.reauthorize ? `Vuelve a conectar ${label}` : `Conecta ${label}`}
        </p>
        <p className="mt-0.5 line-clamp-2 text-sm text-[var(--text-muted)]">
          {connected
            ? 'El agente ya puede usar sus herramientas.'
            : request.reason || `El agente necesita acceso a ${label} para seguir con la tarea.`}
        </p>
        {!connected && spec && (
          <div className="mt-2 space-y-1 break-words text-sm text-[var(--text-secondary)]">
            <p>{spec.description || 'Consulta las herramientas disponibles en Complementos.'}</p>
            <p>Permisos solicitados · {spec.scopes.length ? spec.scopes.join(', ') : 'El proveedor los indica al autorizar.'}</p>
            {!!spec.missing_scopes?.length && <p>Faltan permisos · {spec.missing_scopes.join(', ')}</p>}
            {spec.agent_tools === 'none' && <p>Este conector aún no ofrece herramientas al agente.</p>}
            <p>Acceso limitado a tu cuenta y a los permisos que concedas. Puedes desconectar la app en Complementos.</p>
            {!!spec.mail_scopes?.length && <p>El envío de correo requiere activar Correo y aprobar cada mensaje.</p>}
            {spec.id === 'slack' && <p>Solo se puede publicar en canales públicos. Cada mensaje requiere tu aprobación.</p>}
            {spec.status_message && <p>{spec.status_message}</p>}
          </div>
        )}
        {(connected || (request.reauthorize && spec?.connected)) && !continued && (
          <p className="mt-2 break-words text-sm">{message}</p>
        )}
      </div>
      {connected ? (
        <button
          type="button"
          disabled={continued || !onContinue}
          onClick={continueTask}
          className={`${CATALOG_PILL} ${continued ? PILL_QUIET : PILL_SOLID} disabled:cursor-default`}
        >
          {continued ? (
            <>
              <Check size={14} aria-hidden className="mr-1" />
              Enviado
            </>
          ) : (
            'Continuar'
          )}
        </button>
      ) : (
        <div className="flex flex-wrap justify-end gap-1.5">
          {request.reauthorize && spec?.connected && (
            <button type="button" disabled={continued || !onContinue} onClick={continueTask}
              className={`${CATALOG_PILL} ${PILL_QUIET}`}>
              {continued ? 'Enviado' : 'Ya renové'}
            </button>
          )}
          <button
            type="button"
            disabled={!onOpen || !spec || waiting}
            onClick={() => onOpen?.(request.provider)}
            className={`${CATALOG_PILL} ${PILL_SOLID}`}
          >
            <span className="inline-grid">
              <span className={`col-start-1 row-start-1 ${waiting ? 'invisible' : ''}`} aria-hidden={waiting || undefined}>
                {request.reauthorize ? 'Reconectar' : 'Conectar'}
              </span>
              <span className={`col-start-1 row-start-1 ${waiting ? '' : 'invisible'}`} aria-hidden={!waiting || undefined}>Conectando…</span>
            </span>
          </button>
        </div>
      )}
    </section>
  );
}
