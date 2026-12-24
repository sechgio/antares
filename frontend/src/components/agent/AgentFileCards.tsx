import { useContext, useEffect, useState } from 'react';
import { CloudDownload, FileSpreadsheet, FileText, Reply } from 'lucide-react';
import { agentApi, type AgentFileInfo } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import { FileForwardContext, FilePreviewContext, localPreviewResource } from './filePreviewContext';

const DELIVERABLE = /\.(pdf|xlsx|xlsm|xls|csv|tsv|docx)$/i;
const MAX_FILES = 20;
const CLOCK_SLACK_MS = 2_000;
const REFERENCE = /\]\((<[^>\n]+>|[^)\s]+)\)|`([^`\n]+)`/g;

export function fileReferences(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(REFERENCE)) {
    const resource = localPreviewResource(match[1] ?? match[2]);
    if (resource && DELIVERABLE.test(resource)) found.add(resource);
    if (found.size === MAX_FILES) break;
  }
  return [...found];
}

const infoCache = new Map<string, Promise<AgentFileInfo[]>>();

function loadInfo(sessionId: string, resources: string[]) {
  const key = `${sessionId}\n${resources.join('\n')}`;
  let hit = infoCache.get(key);
  if (!hit) {
    hit = agentApi.agentFileInfo(sessionId, resources).then((result) => result.files);
    hit.catch(() => infoCache.delete(key));
    infoCache.set(key, hit);
    if (infoCache.size > 200) infoCache.delete(infoCache.keys().next().value!);
  }
  return hit;
}

export function _resetFileInfoCache() {
  infoCache.clear();
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} kB`;
  return `${(bytes / 1_000_000).toLocaleString('es', { maximumFractionDigits: 1 })} MB`;
}

function kind(name: string) {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  if (['xlsx', 'xlsm', 'xls', 'csv', 'tsv'].includes(extension))
    return { Icon: FileSpreadsheet, band: 'bg-[var(--accent-green)]' };
  if (extension === 'pdf') return { Icon: FileText, band: 'bg-[var(--accent-red)]' };
  return { Icon: FileText, band: 'bg-[var(--accent-blue)]' };
}

export default function AgentFileCards({ sessionId, text, since }: { sessionId: string; text: string; since: number }) {
  const onPreview = useContext(FilePreviewContext);
  const onForward = useContext(FileForwardContext);
  const { addToast } = useToast();
  const [files, setFiles] = useState<Extract<AgentFileInfo, { exists: true }>[]>([]);
  const resources = fileReferences(text);
  const key = resources.join('\n');

  useEffect(() => {
    if (!key) {
      setFiles([]);
      return;
    }
    let cancelled = false;
    loadInfo(sessionId, key.split('\n')).then(
      (items) => {
        if (!cancelled)
          setFiles(
            items.filter(
              (item): item is Extract<AgentFileInfo, { exists: true }> =>
                item.exists && item.mtime_ms >= since - CLOCK_SLACK_MS,
            ),
          );
      },
      () => {
        if (!cancelled) setFiles([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sessionId, key, since]);

  if (!files.length) return null;
  const download = async (resource: string) => {
    try {
      const result = await agentApi.agentFileSave(sessionId, resource);
      if (result.saved) addToast({ message: `Guardado como ${result.name}`, type: 'success' });
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo descargar el archivo'), type: 'error' });
    }
  };
  const reveal = 'opacity-0 transition-opacity group-hover/file:opacity-100 [@media(hover:none)]:opacity-100 group-focus-within/file:opacity-100';
  return (
    <div role="group" aria-label="Archivos creados" className="flex w-[360px] max-w-full flex-col gap-2">
      {files.map((file) => {
        const { Icon, band } = kind(file.name);
        const dot = file.name.lastIndexOf('.');
        const base = dot > 0 ? file.name.slice(0, dot) : file.name;
        const extension = dot > 0 ? file.name.slice(dot) : '';
        return (
          <div key={file.resource} className="group/file flex min-w-0 items-center gap-1">
            <div className="relative min-w-0 flex-1">
              <button
                type="button"
                title={file.name}
                aria-label={`Previsualizar ${file.name}`}
                disabled={!onPreview}
                onClick={() => onPreview?.(file.resource)}
                className="flex w-full min-w-0 items-center gap-3 rounded-2xl bg-[var(--bg-elevated)] p-3 pr-14 text-left transition-colors hover:bg-[var(--bg-input)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
              >
                <span
                  className="relative flex size-10 shrink-0 items-start justify-center overflow-hidden rounded-lg bg-[var(--bg-input)] pt-1.5 text-[var(--text-muted)]"
                  aria-hidden="true"
                >
                  <Icon size={18} strokeWidth={1.75} />
                  <span className={`absolute inset-x-0 bottom-0 h-2.5 ${band}`} />
                </span>
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="flex min-w-0 text-base font-medium text-[var(--text-primary)]">
                    <span className="truncate">{base}</span>
                    <span className="shrink-0">{extension}</span>
                  </span>
                  <span className="text-sm text-[var(--text-muted)]">{formatFileSize(file.size)}</span>
                </span>
              </button>
              <button
                type="button"
                title="Descargar"
                aria-label={`Descargar ${file.name}`}
                onClick={() => void download(file.resource)}
                className={`absolute right-3 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] ${reveal}`}
              >
                <CloudDownload size={17} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            {onForward && (
              <button
                type="button"
                title="Reenviar al mensaje"
                aria-label={`Reenviar ${file.name} al mensaje`}
                onClick={() => onForward(file.resource)}
                className={`flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] ${reveal}`}
              >
                <Reply size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
