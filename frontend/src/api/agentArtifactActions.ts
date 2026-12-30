import type { AgentApproval } from './agentApi';

type Target = {
  session_id: string;
  artifact_id: string;
  file_index: number;
  request_id?: string;
  sha256?: string;
};

type PrintOptions = { printer_name?: string; copies?: number; pages?: string; duplex?: string; quality?: string };
type PageOptions = { color_scheme?: 'light' | 'dark' };

export type ArtifactAction = Target &
  (
    | ({ action: 'preview'; page?: number; full_size?: boolean } & PageOptions)
    | ({ action: 'embed'; panel_id?: string; state_json?: string } & PageOptions)
    | { action: 'review' | 'open' | 'open_in_browser' | 'save'; page?: number }
    | ({ action: 'print'; page?: number } & PrintOptions)
    | { action: 'versions' }
    | { action: 'restore'; revision: number }
    | { action: 'revision_detail'; revision?: number }
    | { action: 'save_markdown'; markdown: string; sha256: string }
    | {
        action: 'save_design_adjustments';
        sha256: string;
        adjustments: Record<string, Record<string, string | number>>;
      }
    | { action: 'save_living_ui'; panel_id: string; state_json: string }
  );

export type ArtifactRevision = {
  revision: number;
  parent_revision: number | null;
  at?: number;
  provenance?: Record<string, unknown>;
  files?: { index?: number; name?: string; sha256?: string; bytes?: number; available?: boolean }[];
};

export type AgentArtifactActionResult = {
  size?: number;
  summary?: string;
  markdown?: string;
  detail?: string;
  code?: { html: string; script: string };
  saved_id?: string;
  png_base64?: string;
  html?: string;
  pages?: number;
  sha256?: string;
  reviewed?: boolean;
  approval?: AgentApproval;
  cancelled?: boolean;
  opened?: boolean;
  url?: string;
  design_current?: boolean;
  revisions?: ArtifactRevision[];
  tombstoned?: boolean;
  restored?: number;
};

export function revisionHistory({ revisions }: AgentArtifactActionResult) {
  if (!Array.isArray(revisions)) throw new Error('No se pudo comprobar el historial de versiones.');
  return revisions;
}

export function revisionDetail({ detail, markdown, sha256 }: AgentArtifactActionResult) {
  const text = detail ?? markdown;
  if (typeof text !== 'string') throw new Error('No se pudo leer el contenido de la revisión.');
  return { detail: text, markdown, sha256 };
}
