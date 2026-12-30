import type { AgentFilePreviewTarget } from '../../api/agentApi';
import { createContext } from 'react';

export const FileSessionContext = createContext('');
export const FilePreviewContext = createContext<((resource: string) => void) | null>(null);
export const HtmlOpenContext = createContext<((resource: string) => void) | null>(null);
export const FileForwardContext = createContext<((resource: string) => void) | null>(null);

export type FilePreviewRequest<T = AgentFilePreviewTarget> = { sessionId: string; target: T };

export type ArtifactPreviewTarget = {
  kind: 'artifact'; artifactId: string; fileIndex: number; sha256: string; name: string; size: number; reviewed: boolean; onReviewed: () => void;
};
export const ArtifactPreviewContext = createContext<((target: ArtifactPreviewTarget) => void) | null>(null);

export function localPreviewResource(href: string): string | null {
  let resource = href.replace(/^<|>$/g, '').replace(/^(?:attachment|sandbox|adj):(?:\/{1,3})?(?:mnt\/data\/)?/i, '');
  try {
    if (/^file:/i.test(resource)) {
      const url = new URL(resource);
      if (url.hostname && url.hostname !== 'localhost') return null;
      resource = decodeURIComponent(url.pathname).replace(/^\/(?=[a-z]:[\\/])/i, '');
    } else {
      if (/^[a-z][a-z\d+.-]*:/i.test(resource) && !/^[a-z]:[\\/]/i.test(resource)) return null;
      resource = decodeURIComponent(resource);
    }
  } catch { return null; }
  if (resource.startsWith('//') || resource.startsWith('\\\\') || /[\x00-\x1f]/.test(resource)) return null;
  return /\.(zip|pdf|xlsx?|xlsm|csv|tsv|docx|png|jpe?g|gif|webp|bmp|tiff?|txt|md|json|xml|html?|css|js|jsx|ts|tsx|py|yaml|yml|log|sql|ini|toml)$/i.test(resource) ? resource : null;
}
