import { useState } from 'react';
import { FileText, FolderOpen } from 'lucide-react';
import type { AgentSession, AgentDeliverable as Deliverable } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { FirstView } from './AgentFileCards';

type Props = {
  sessions: AgentSession[];
  files: Deliverable[];
  reveal: (file: Deliverable) => Promise<void>;
  preview: (file: Extract<Deliverable, { path: string }>) => void;
};

const date = new Intl.DateTimeFormat('es-PE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Lima' });

export default function DeliverableLibrary({ sessions, files, preview, reveal }: Props) {
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const byId = new Map(sessions.map((item) => [item.id, item]));
  const entries = files
    .map((file) => {
      const session = byId.get(file.session_id);
      const detail = [date.format(file.modified_at), session?.profile?.name || 'Personal', session?.title].join(' · ');
      return { file, detail };
    })
    .filter(({ file, detail }) => (file.name + ' ' + detail).toLowerCase().includes(query.trim().toLowerCase()));
  const open = async (file: Deliverable) => {
    setError('');
    try {
      await reveal(file);
    } catch (err) {
      setError(errorMessage(err, 'No se pudo abrir la carpeta.'));
    }
  };
  return (
    <div className="space-y-3 text-sm">
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label="Buscar entregables"
        placeholder="Buscar por archivo, fecha, sesión o agente"
        className="w-full"
      />
      {error && (
        <p role="alert" className="text-[var(--accent-red)]">
          {error}
        </p>
      )}
      {!entries.length && (
        <p className="py-5 text-center text-[var(--text-secondary)]">
          {files.length ? 'Sin coincidencias' : 'Aquí aparecerán los archivos y borradores de tus conversaciones.'}
        </p>
      )}
      <ul className="divide-y divide-[var(--border-subtle)]">
        {entries.map(({ file, detail }) =>
          file.mail ? (
            <li key={file.id} className="py-3">
              <details>
                <summary className="cursor-pointer break-words font-semibold">{file.name}</summary>
                <p className="my-2 whitespace-pre-wrap break-words">{file.mail.body}</p>
              </details>
              <p className="text-xs text-[var(--text-secondary)]">
                {detail} · Borrador de {file.mail.provider} al crearlo
              </p>
            </li>
          ) : (
            <li key={file.session_id + file.id} className="flex flex-wrap items-center gap-2 py-3">
              <div className="min-w-0 flex-1 basis-52">
                <Button
                  variant="ghost"
                  size="sm"
                  className="max-w-full gap-2 px-0"
                  title={file.path}
                  aria-label={'Vista previa de ' + file.name}
                  onClick={() => preview(file)}
                >
                  <FileText size={16} className="shrink-0" />
                  <strong className="truncate">{file.name}</strong>
                </Button>
                <p className="break-words text-xs text-[var(--text-secondary)]">
                  {detail} · {Math.ceil(file.size / 1024)} KiB
                </p>
                {/\.(?:pdf|xlsx?|xlsm|csv|tsv|docx|md|txt|png|jpe?g)$/i.test(file.name) && (
                  <FirstView key={file.modified_at} sessionId={file.session_id} file={{ resource: file.path }} />
                )}
              </div>
              <Button variant="secondary" size="sm" className="gap-2" onClick={() => void open(file)}>
                <FolderOpen size={14} /> Abrir carpeta
              </Button>
            </li>
          ),
        )}
      </ul>
    </div>
  );
}
