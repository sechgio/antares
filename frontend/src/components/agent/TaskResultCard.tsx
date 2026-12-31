import { useContext } from 'react';
import { CheckCircle2, CircleAlert, FileText, XCircle } from 'lucide-react';
import type { AgentArtifact, AgentMessage, AgentToolCall } from '../../api/agentApi';
import { FilePreviewContext } from './filePreviewContext';
import Button from '../ui/Button';
import { RecordFailure } from './FailureCases';
import { GENERIC_VERIFICATION_SUMMARY } from './taskResultSummary';

const results = {
  exito: { label: 'Éxito', Icon: CheckCircle2, tone: 'text-[var(--accent-green)]', check: 'Comprobación completada' },
  fallo: { label: 'Fallo', Icon: XCircle, tone: 'text-[var(--accent-red)]', check: 'La tarea no terminó' },
  requiere_accion: {
    label: 'Requiere acción',
    Icon: CircleAlert,
    tone: 'text-[var(--accent-yellow)]',
    check: 'Pendiente de confirmar',
  },
};

type Output = { name: string; path?: string };

function outputs(call: AgentToolCall): Output[] {
  if (call.status !== 'done' || call.undo?.undone_at || !call.result) return [];
  if (!call.result.trimStart().startsWith('{')) return [];
  let data;
  try {
    data = JSON.parse(call.result);
  } catch {
    console.warn('No se pudieron identificar los archivos del resultado.');
    return [];
  }
  if (!data || data.error || data.success === false) return [];
  if (call.name === 'mail_draft' && data.mail_draft?.sha256) return [{ name: 'Borrador de correo' }];
  const candidates: unknown[] = [data.saved_path, data.output_path, data.outputPath];
  if (['fs_write', 'fs_edit'].includes(call.name)) candidates.push(data.path);
  if (Array.isArray(data.artifact?.files)) {
    for (const file of data.artifact.files) candidates.push(file?.path);
  }
  return candidates
    .filter((path): path is string => typeof path === 'string' && /^(?:[a-z]:[\\/]|\/)/i.test(path))
    .map((path) => ({ name: path.split(/[\\/]/).pop() || path, path }));
}

function turnFiles(message: AgentMessage, messages: AgentMessage[], artifacts?: AgentArtifact[]) {
  const files = new Map<string, Output>();
  for (const part of messages) {
    for (const call of part.tool_calls ?? []) {
      for (const file of outputs(call)) files.set(file.path ?? call.id, file);
    }
    if (part === message) break;
    if (part.outcome) files.clear();
  }
  const names = new Set([...files.values()].map((file) => file.name));
  for (const artifact of artifacts ?? []) {
    for (const file of artifact.files) {
      if (!names.has(file.name)) files.set(artifact.id + file.name, { name: file.name });
    }
  }
  return files;
}

function nextStep(outcome: NonNullable<AgentMessage['outcome']>, files: number) {
  if (outcome === 'fallo') return 'Revisa el error y corrige la causa antes de reintentar.';
  if (outcome === 'requiere_accion') return 'Resuelve lo pendiente y pide que se compruebe el resultado.';
  return files
    ? 'Abre el entregable para revisarlo antes de compartirlo.'
    : 'Puedes pedir más detalle o una versión en otro formato.';
}

export default function TaskResultCard({
  message,
  messages,
  artifacts,
  privateChat,
}: {
  privateChat?: boolean;
  message: AgentMessage;
  messages: AgentMessage[];
  artifacts?: AgentArtifact[];
}) {
  const preview = useContext(FilePreviewContext);
  if (!message.outcome) return null;
  if (message.outcome === 'requiere_accion' && message.summary === GENERIC_VERIFICATION_SUMMARY) return null;
  const { label, Icon, tone, check } = results[message.outcome];
  const files = turnFiles(message, messages, artifacts);
  return (
    <section
      aria-label="Resultado de la tarea"
      className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-sm text-[var(--text-secondary)]"
    >
      <div className="flex items-center gap-2">
        <Icon size={16} className={tone} aria-hidden="true" />
        <strong className="text-base text-[var(--text-primary)]">{label}</strong>
      </div>
      {message.summary && !message.content.includes(message.summary) && (
        <p className="break-words">{message.summary}</p>
      )}
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1.5">
        <dt className="text-[var(--text-muted)]">Archivos</dt>
        <dd className="flex min-w-0 flex-wrap gap-1">
          {!files.size && 'Sin archivos registrados'}
          {[...files].map(([key, { name, path }]) =>
            path && preview ? (
              <Button
                key={key}
                size="sm"
                variant="secondary"
                className="max-w-full gap-1"
                onClick={() => preview(path)}
                title={path}
              >
                <FileText size={13} />
                <span className="truncate">{name}</span>
              </Button>
            ) : (
              <span key={key} className="break-all">
                {name}
              </span>
            ),
          )}
        </dd>
        <dt className="text-[var(--text-muted)]">Verificación</dt>
        <dd>{check}</dd>
        <dt className="text-[var(--text-muted)]">Siguiente paso</dt>
        <dd>{nextStep(message.outcome, files.size)}</dd>
      </dl>
      {!privateChat && message.outcome !== 'exito' && <RecordFailure message={message} messages={messages} />}
    </section>
  );
}
