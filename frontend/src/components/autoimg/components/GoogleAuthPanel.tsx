import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, KeyRound, Loader2, LogOut, Pencil, Sheet, User } from 'lucide-react';
import { api, onNotify } from '../../../api';
import { parseSheetId } from '../utils/parseSheetId';
import {
  INPUT_SM_CLASS,
  InlineMessage,
  SidebarSection,
  StatusChip,
} from './shared';
import Button from '@/components/ui/Button';
import { errorMessage } from '@/utils/errors';
import { useLocalStorageState } from '@/hooks/useLocalStorageState';

const OAUTH_CONFIGURED_HINT_KEY = 'antares_autoimg_oauth_configured';
const parseOAuthConfiguredHint = (raw: string) => raw === 'true';

interface GoogleAuthPanelProps {
  onAuthChange?: (connected: boolean) => void;
  onSheetLinked?: () => void;
  initialConnected?: boolean;
}

export default function GoogleAuthPanel({ onAuthChange, onSheetLinked, initialConnected }: GoogleAuthPanelProps) {
  const connectedHint = Boolean(initialConnected);
  const [oauthConfigured, setOauthConfigured] = useLocalStorageState(OAUTH_CONFIGURED_HINT_KEY, {
    parse: parseOAuthConfiguredHint,
    fallback: connectedHint,
  });
  const [storageConfidential, setStorageConfidential] = useState(true);
  const [savedClientIdMasked, setSavedClientIdMasked] = useState('');
  const [editingOAuth, setEditingOAuth] = useState(false);
  const [clientId, setClientId] = useState('');
  const [connected, setConnected] = useState(connectedHint);
  const [email, setEmail] = useState('');
  const [authUrl, setAuthUrl] = useState('');
  const [awaitingAuth, setAwaitingAuth] = useState(false);
  const [sheetId, setSheetId] = useState('');
  const [sheetName, setSheetName] = useState('');
  const [sheetNotice, setSheetNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const refreshOAuthConfig = useCallback(async () => {
    try {
      const status = await api.autoimgOAuthConfigStatus();
      setOauthConfigured(status.configured);
      setStorageConfidential(status.storage_confidential !== false);
      setSavedClientIdMasked(status.client_id_masked || '');
      if (status.configured) setEditingOAuth(false);
    } catch {
      setError('No se pudo consultar la configuración de Google.');
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const status = await api.autoimgSheetsAuthStatus();
      if ('unreachable' in status && status.unreachable) {
        setError('No se pudo verificar la conexión con Google. Se muestra la última cuenta guardada.');
      }
      setConnected(status.authenticated);
      setEmail(status.email || '');
      onAuthChange?.(status.authenticated);
      return status.authenticated;
    } catch {
      setError('No se pudo comprobar la conexión con Google.');
    }
  }, [onAuthChange]);

  const refreshSheetConfig = useCallback(async () => {
    try {
      const config = await api.autoimgSheetsGetConfig();
      if (config.sheet_id) {
        setSheetId(config.sheet_id);
        setSheetName(config.name || config.sheet_id);
        if (config.linked) onSheetLinked?.();
      }
    } catch {
      setError('No se pudo restaurar la hoja de Google Sheets.');
    }
  }, [onSheetLinked]);

  useEffect(() => {
    refreshOAuthConfig();
    void refreshStatus().then((authenticated) => {
      if (authenticated) void refreshSheetConfig();
    });
  }, [refreshOAuthConfig, refreshStatus, refreshSheetConfig]);

  useEffect(() => {
    return onNotify((method, params) => {
      if (method === 'autoimg.auth.complete' && params && typeof params === 'object') {
        const p = params as { authenticated?: boolean; email?: string };
        setAwaitingAuth(false);
        setAuthUrl('');
        setError('');
        setConnected(!!p.authenticated);
        setEmail(p.email || '');
        onAuthChange?.(!!p.authenticated);
        if (p.authenticated) void refreshSheetConfig();
      }
      if (method === 'autoimg.auth.error' && params && typeof params === 'object') {
        const p = params as { message?: string };
        setAwaitingAuth(false);
        setError(p.message || 'Error al conectar con Google');
      }
    });
  }, [onAuthChange, refreshSheetConfig]);

  const handleSaveOAuth = async () => {
    if (!clientId.trim()) return;
    setLoading(true);
    setError('');
    try {
      await api.autoimgOAuthConfigSave(clientId.trim());
      await refreshOAuthConfig();
    } catch (e) {
      setError(errorMessage(e, 'Error al guardar credenciales'));
    } finally {
      setLoading(false);
    }
  };

  const handleStartAuth = async () => {
    setLoading(true);
    setError('');
    setAuthUrl('');
    try {
      const { url } = await api.autoimgSheetsAuthUrl();
      setAuthUrl(url);
      setAwaitingAuth(true);
    } catch (e) {
      setError(errorMessage(e, 'Error de autenticación'));
      setAwaitingAuth(false);
    } finally {
      setLoading(false);
    }
  };

  const finishAuth = async (action: () => Promise<void>, failure: string) => {
    setLoading(true);
    setError('');
    try {
      await action();
    } catch {
      setError(failure);
    } finally {
      setLoading(false);
    }
  };

  const handleCancelAuth = () => finishAuth(async () => {
    await api.autoimgSheetsAuthCancel();
    setAwaitingAuth(false);
    setAuthUrl('');
  }, 'No se pudo cancelar la conexión con Google.');

  const handleDisconnect = () => finishAuth(async () => {
    try {
      await api.autoimgSheetsAuthRevoke();
    } finally {
      setEmail('');
      setSheetId('');
      setSheetName('');
      setSheetNotice('');
      setAuthUrl('');
      setAwaitingAuth(false);
      await refreshStatus();
    }
  }, 'No se pudo confirmar la revocación de acceso. Revisa los permisos en tu cuenta de Google.');

  const resolvedSheetId = parseSheetId(sheetId);

  const handleOpenSheet = async () => {
    if (!resolvedSheetId) return;
    setLoading(true);
    setError('');
    setSheetNotice('');
    try {
      const res = await api.autoimgSheetsOpen(resolvedSheetId);
      if (res.success) {
        setSheetName(res.name || sheetId);
        if (!res.config_persisted) {
          setError(res.config_error || 'El Sheet se abrió, pero no se pudo guardar la configuración.');
        }
        if (res.created_tabs?.length) {
          setSheetNotice(`Pestañas creadas: ${res.created_tabs.join(', ')}`);
        }
        onSheetLinked?.();
      }
    } catch (e) {
      setError(errorMessage(e, 'Error al abrir Sheet'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <SidebarSection
        icon={KeyRound}
        title="OAuth"
        badge={oauthConfigured && !editingOAuth ? <StatusChip ok label="Listo" /> : undefined}
      >
        {!storageConfidential && (
          <InlineMessage tone="info">
            El almacenamiento seguro del sistema no está disponible: las credenciales se guardarán con protección reducida.
          </InlineMessage>
        )}
        {oauthConfigured && !editingOAuth ? (
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate font-mono text-2xs text-[var(--text-muted)]">
              {savedClientIdMasked}
            </p>
            <Button variant="none" size="none"
              onClick={() => {
                setEditingOAuth(true);
                setClientId('');
              }}
              className="inline-flex shrink-0 items-center gap-1 text-2xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-secondary)]"
            >
              <Pencil size={12} />
              Editar
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Client ID (app de escritorio)"
              className={`${INPUT_SM_CLASS} font-mono`}
            />
            <InlineMessage tone="info">
              El flujo autoriza con PKCE: no se pide ni se guarda ningún Client Secret.
            </InlineMessage>
            <div className="flex gap-2">
              <Button variant="none" size="none"
                onClick={handleSaveOAuth}
                disabled={loading || !clientId.trim()}
                className="flex-1 rounded-md bg-[var(--accent-primary)] py-1.5 text-xs font-medium text-[var(--text-on-accent)] transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
              >
                {loading ? 'Guardando…' : 'Guardar'}
              </Button>
              {oauthConfigured && (
                <Button variant="none" size="none"
                  onClick={() => setEditingOAuth(false)}
                  className="rounded-md px-2.5 py-1.5 text-xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-secondary)]"
                >
                  Cancelar
                </Button>
              )}
            </div>
          </div>
        )}
      </SidebarSection>

      <SidebarSection
        icon={User}
        title="Cuenta Google"
        badge={connected ? <StatusChip ok label="Activa" /> : undefined}
        muted={!oauthConfigured}
      >
        {!oauthConfigured ? (
          <p className="text-2xs text-[var(--text-muted)]">Guarda OAuth primero.</p>
        ) : connected ? (
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">
              {email || 'Conectado'}
            </p>
            <Button variant="none" size="none"
              onClick={handleDisconnect}
              disabled={loading}
              className="inline-flex shrink-0 items-center gap-1 text-2xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-secondary)] disabled:opacity-50"
            >
              {loading ? <Loader2 size={12} className="animate-spin" /> : <LogOut size={12} />}
              Salir
            </Button>
          </div>
        ) : awaitingAuth ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-2xs text-[var(--text-muted)]">
              <Loader2 size={12} className="shrink-0 animate-spin" />
              Esperando autorización…
            </div>
            {authUrl && (
              <a
                href={authUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-2xs text-[var(--accent-primary-hover)] underline-offset-2 hover:underline"
              >
                <ExternalLink size={12} />
                Reabrir enlace
              </a>
            )}
            <Button variant="none" size="none"
              onClick={handleCancelAuth}
              disabled={loading}
              className="text-2xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-secondary)] disabled:opacity-50"
            >
              Cancelar
            </Button>
          </div>
        ) : (
          <Button variant="none" size="none"
            onClick={handleStartAuth}
            disabled={loading}
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-[var(--border-medium)] bg-[var(--bg-base)] py-2 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <ExternalLink size={12} />}
            Conectar con Google
          </Button>
        )}
      </SidebarSection>

      {connected && (
        <SidebarSection
          icon={Sheet}
          title="Sheet"
          badge={sheetName ? <StatusChip ok label="Vinculado" /> : undefined}
        >
          <div className="flex gap-1.5">
            <input
              type="text"
              value={sheetId}
              onChange={(e) => setSheetId(e.target.value)}
              placeholder="URL o ID del Sheet"
              className={`${INPUT_SM_CLASS} min-w-0 flex-1 font-mono`}
            />
            <Button variant="none" size="none"
              onClick={handleOpenSheet}
              disabled={loading || !resolvedSheetId}
              className="shrink-0 rounded-md border border-[var(--border-medium)] px-2.5 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              Vincular
            </Button>
          </div>
          {sheetName && (
            <p className="mt-1.5 truncate text-2xs text-[var(--text-muted)]" title={sheetName}>
              {sheetName}
            </p>
          )}
          {sheetNotice && <InlineMessage tone="success">{sheetNotice}</InlineMessage>}
        </SidebarSection>
      )}

      {error && (
        <div className="px-4 pb-3">
          <InlineMessage tone="error">{error}</InlineMessage>
        </div>
      )}
    </>
  );
}
