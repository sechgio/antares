import { useContext, useEffect, useRef, useState } from 'react';
import { CloudDownload, FileSpreadsheet, FileText, Reply } from 'lucide-react';
import { agentApi, type AgentFileInfo, type AgentFilePreview } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import { FileForwardContext, FilePreviewContext } from './filePreviewContext';
import { RevisionControls } from './RevisionControls';
import { fileReferences, loadInfo } from './verifiedFiles';
export { fileReferences, _resetFileInfoCache } from './verifiedFiles';

const CLOCK_SLACK_MS = 2_000;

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

type File = Extract<AgentFileInfo, { exists: true }>;

function firstLines(data: AgentFilePreview) {
  if (data.kind === 'image' || data.kind === 'pdf')
    return <img alt="" className="h-14 max-w-full rounded object-contain" src={'data:image/png;base64,' + data.png_base64} />;
  if (data.kind === 'spreadsheet') return data.rows.slice(0, 2).map(row => row.slice(0, 4).join(' · ')).join('\n');
  if (data.kind === 'document') {
    const block = data.blocks[0];
    return block?.kind === 'table' ? block.rows[0]?.join(' · ') : block?.text;
  }
  return data.text.slice(0, 200);
}

export function FirstView({ sessionId, file }: { sessionId: string; file: Pick<File, 'resource'> }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [view, setView] = useState<ReturnType<typeof firstLines>>('');
  useEffect(() => {
    let cancelled = false;
    const show = () => {
      void agentApi.agentFilePreview(sessionId, { kind: 'resource', resource: file.resource }).then(
        data => { if (!cancelled) setView(firstLines(data) || 'Archivo sin contenido visible'); },
        () => { if (!cancelled) setView('Vista previa no disponible'); },
      );
    };
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer?.disconnect();
        show();
      }
    }) : null;
    if (observer && ref.current) observer.observe(ref.current);
    else show();
    return () => { cancelled = true; observer?.disconnect(); };
  }, [sessionId, file.resource]);
  return <span ref={ref} className="mt-1 line-clamp-2 whitespace-pre-line break-all text-xs">{view}</span>;
}

function identity(file: File) {
  const key = file.file_id ?? file.resource.replaceAll('\\', '/').toLowerCase();
  return key + ':' + (file.sha256 ?? file.mtime_ms);
}

function uniqueFiles(items: AgentFileInfo[], since: number) {
  const files = new Map<string, File>();
  for (const item of items) {
    if (item.exists && item.mtime_ms >= since - CLOCK_SLACK_MS && !files.has(identity(item)))
      files.set(identity(item), item);
  }
  return [...files.values()];
}

export default function AgentFileCards({ sessionId, text, since, artifactIds = [] }: {
  sessionId: string; text: string; since: number; artifactIds?: string[];
}) {
  const onPreview = useContext(FilePreviewContext);
  const onForward = useContext(FileForwardContext);
  const { addToast } = useToast();
  const [loaded, setFiles] = useState<{ id: string; files: File[]; error?: string }>();
  const [reload, refresh] = useState(0);
  const resources = fileReferences(text);
  const key = resources.join('\n');
  const id = JSON.stringify([sessionId, key, since, reload]);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    loadInfo(sessionId, key.split('\n')).then(
      (items) => {
        if (!cancelled) setFiles({ id, files: uniqueFiles(items, since) });
      },
      (error) => {
        if (!cancelled) setFiles({ id, files: [], error: errorMessage(error, 'No se pudieron comprobar los archivos') });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sessionId, key, since, id]);

  if (!loaded || loaded.id !== id) return null;
  if (loaded.error) return <p role="status" className="text-sm">{loaded.error}</p>;
  const files = loaded.files.filter(file => !file.artifact_id || !artifactIds.includes(file.artifact_id));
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
          <div key={identity(file)} className="group/file flex min-w-0 flex-wrap items-center gap-1">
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
                  <span className="text-sm text-[var(--text-muted)]">{extension.slice(1).toUpperCase()} · {formatFileSize(file.size)} · {file.revision ? 'v' + file.revision : new Date(file.mtime_ms).toLocaleString('es-PE')}</span>
                  <span className="truncate text-xs text-[var(--text-muted)]">{text.split('\n').find(line => line.includes(file.name))?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`*]/g, '') ?? 'Archivo generado'}</span>
                  {file.file_id && <FirstView sessionId={sessionId} file={file} />}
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
            {file.history_id && file.sha256 && <div className="w-full">
              <RevisionControls request={{ session_id: sessionId, artifact_id: file.history_id, file_index: 0, sha256: file.sha256 }}
                onSaved={() => refresh(value => value + 1)} />
            </div>}
          </div>
        );
      })}
    </div>
  );
}
