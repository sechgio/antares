import { agentApi, type AgentPermissionMode } from './api/agentApi';
import { aiProvidersApi } from './api/aiProvidersApi';
import { createAutoimgApi } from './api/autoimgApi';
import { resetCanvasHistoryTransportForTests } from './api/canvasHistoryTransport';
import { canvasApi } from './api/canvasApi';
import { catalogApi } from './api/catalogApi';
import { connectionsApi } from './api/connectionsApi';
import { conversionApi } from './api/conversionApi';
import { _invoke } from './api/core';
import { designApi } from './api/designApi';
import { evidenciaVolanteoApi } from './api/evidenciaVolanteoApi';
import { formatosApi } from './api/formatosApi';
import { historyApi } from './api/historyApi';
import { mcpApi } from './api/mcpApi';
import { panelAvisoCorteApi } from './api/panelAvisoCorteApi';
import { reportsApi } from './api/reportsApi';
import { selladorApi } from './api/selladorApi';
import { createSpotifyApi } from './api/spotifyApi';
import { spreadsheetApi } from './api/spreadsheetApi';
import { systemApi } from './api/systemApi';
import { toolsApi } from './api/toolsApi';
import { ubicacionesApi } from './api/ubicacionesApi';

export {
  AntaresAPIError,
  apiRetryAfterMs,
  getBackendStatus,
  invalidateApiCache,
  onNotify,
  restartBackend,
  _resetBackendReadyForTests,
} from './api/core';
export type { BackendHealthStatus } from './api/core';
export type { PreviewBody, ProcessBody, SequenceMode } from './api/conversionApi';
export type {
  DesignDocument,
  DesignFinding,
  DesignListItem,
  DesignMemoryResponse,
  DesignPagePreset,
} from './api/designApi';
export type { GenerarUbicacionesData } from './api/ubicacionesApi';
export type { SpotifyAuthStatus } from './api/spotifyApi';

export interface AgentPolicyPreviewRow {
  action: string;
  label: string;
  decision: 'allow' | 'ask' | 'block';
  alwaysAsk: boolean;
}

export function _resetCanvasHistoryTransportForTests(): void {
  resetCanvasHistoryTransportForTests();
}

export const api = {
  ...systemApi,
  ...conversionApi,
  ...catalogApi,
  ...historyApi,
  ...formatosApi,
  ...canvasApi,
  ...toolsApi,
  ...reportsApi,
  ...selladorApi,
  ...spreadsheetApi,
  ...ubicacionesApi,
  ...panelAvisoCorteApi,
  ...evidenciaVolanteoApi,
  ...designApi,
  ...agentApi,
  agentPolicyPreview: (mode: AgentPermissionMode, sampleActions?: string[]) =>
    window.electronAPI?.agentPolicyPreviewAvailable
      ? _invoke<AgentPolicyPreviewRow[]>('agent_policy_preview', { mode, ...(sampleActions ? { sampleActions } : {}) })
      : Promise.resolve(null),
  ...connectionsApi,
  ...mcpApi,
  ...aiProvidersApi,
  ...createAutoimgApi(_invoke),
  ...createSpotifyApi(_invoke),
};
