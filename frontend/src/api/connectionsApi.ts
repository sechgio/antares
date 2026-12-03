import { _invoke } from './core';
import type { ConnectorHealth } from './mcpApi';

interface ConnectionState {
  state?: 'connecting' | 'unconfigured' | 'unavailable' | 'disconnected' | 'reauth_required' | 'missing_scopes' | 'connected';
  /** Vocabulario de salud compartido con los servidores MCP. */
  health?: ConnectorHealth;
  status_message?: string;
  missing_scopes?: string[];
  public_app?: boolean;
  mail_enabled?: boolean;
  mail_scopes?: string[];
}

export interface ConnectionProviderSpec extends ConnectionState {
  id: string;
  label: string;
  description: string;
  docs: string;
  auth_type: 'oauth_secret' | 'oauth_pkce' | 'mcp_oauth';
  /** De dónde salen las herramientas del agente: servicio nativo, servidor MCP remoto o ninguna todavía. */
  agent_tools?: 'native' | 'mcp' | 'none';
  requires_client_secret: boolean;
  scopes: string[];
  redirect_hint: string;
  provider: string;
  category?: string;
  configured: boolean;
  client_id_masked?: string;
  connected: boolean;
  account?: string | null;
  expiry_date?: number | null;
  scope?: string | null;
}

export interface ConnectionCategory {
  id: string;
  label: string;
}

export const connectionsApi = {
  connectionsProviders: () =>
    _invoke<{ providers: ConnectionProviderSpec[]; categories: ConnectionCategory[] }>(
      'connections_providers',
    ),
  connectionsOauthConfigSave: (params: {
    provider: string;
    client_id: string;
    client_secret?: string;
  }) => _invoke<{ success: boolean; configured: boolean }>('connections_oauth_config_save', params),
  connectionsConnect: (provider: string) =>
    _invoke<{ url: string; redirect_uri: string; opened: boolean }>('connections_connect', {
      provider,
    }),
  connectionsMailEnable: (provider: string, enabled: boolean) =>
    _invoke('connections_mail_enable', { provider, enabled }),
  connectionsCancel: (provider: string) =>
    _invoke<{ success: boolean }>('connections_cancel', { provider }),
  connectionsDisconnect: (provider: string) =>
    _invoke<{ success: boolean }>('connections_disconnect', { provider }),
};
