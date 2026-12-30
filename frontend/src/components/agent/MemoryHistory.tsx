import type { AgentMemoryItem, AgentProfile } from '../../api/agentApi';
import { MemoryOrigin, memoryAuthor } from './MemoryOrigin';
import { LAYERS, memoryLayer } from './memoryFilter';
import Button from '../ui/Button';

export const TOPICS = { user_profile: 'Perfil del usuario', organization: 'Organización' };

type Version = AgentMemoryItem['versions'][number];

function origin(version: Version) {
  const sessions = version.origin_sessions?.join(', ') || version.source.session_id;
  const edited = version.source.edited_in;
  return [
    new Date(version.created_at).toLocaleString('es'),
    sessions && 'Chat ' + sessions,
    edited && 'Edición en ' + edited,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function MemoryEvidence({ source }: Pick<AgentMemoryItem, 'source'>) {
  if (!source.source_layer || !source.evidence_ids?.length) return null;
  return (
    <details className="break-all text-2xs text-[var(--text-muted)]">
      <summary className="cursor-pointer py-1">Evidencia · {LAYERS[source.source_layer]}</summary>
      {source.journal_ids?.length ? <p>Diario · {source.journal_ids.join(', ')}</p> : null}
      {source.message_id && <p>Mensaje · {source.message_id}</p>}
      {source.op_ids?.length ? <p>Operaciones · {source.op_ids.join(', ')}</p> : null}
      {source.artifact_ids?.length ? <p>Entregables · {source.artifact_ids.join(', ')}</p> : null}
    </details>
  );
}

export function MemoryHistory({ item, restore }: { item: AgentMemoryItem; restore: (version: number) => void }) {
  const versions = item.versions.filter((v) => v.version < item.version).reverse();
  if (!versions.length) return null;
  return (
    <details className="w-full text-xs">
      <summary className="cursor-pointer py-1 text-[var(--text-secondary)]">Historial de versiones</summary>
      {versions.map((v) => (
        <div key={v.version} className="space-y-1 break-words border-t border-[var(--border-subtle)] py-2">
          <p className="text-2xs text-[var(--text-muted)]">
            v{v.version} · {origin(v)}
          </p>
          <MemoryEvidence source={v.source} />
          {v.title && v.title !== item.title && <strong>{v.title}</strong>}
          <p className="whitespace-pre-wrap">{v.content ?? v.when}</p>
          {v.date && <p>{v.date}</p>}
          {v.aliases?.length ? <p>{v.aliases.join(', ')}</p> : null}
          {v.workstream_status && <p>{[v.workstream_status, v.next_step, v.needs].filter(Boolean).join(' · ')}</p>}
          {v.steps?.map((step, index) => (
            <p key={index}>
              {index + 1}. {step.purpose}
            </p>
          ))}
          <Button size="sm" variant="secondary" onClick={() => restore(v.version)}>
            Volver a v{v.version}
          </Button>
        </div>
      ))}
    </details>
  );
}

export function MemoryDate({ item }: { item: AgentMemoryItem }) {
  const current = item.versions.find((v) => v.version === item.version);
  if (!current) return null;
  const first = item.versions.find((v) => v.version === 1);
  return (
    <p className="break-words text-2xs text-[var(--text-muted)]">
      {first ? 'Guardado' : 'Actualizado'} · {new Date((first ?? current).created_at).toLocaleString('es')}
    </p>
  );
}

function receiptSource(receipts: number): string {
  if (!receipts) return 'Origen del mensaje no verificable';
  return `Aprendido de ${receipts} comprobante${receipts === 1 ? '' : 's'}`;
}

function sourceText(item: AgentMemoryItem): string {
  if (item.source.kind === 'user') {
    return item.source.reverted_to
      ? `Restaurado a la versión ${item.source.reverted_to}`
      : 'Corregido por ti en Memoria';
  }
  if (item.source.journal_ids?.length) return 'Consolidado a partir del diario';
  if (item.source.via === 'session_summary') return 'Resumen de sesión';
  return receiptSource(item.source.op_ids?.length ?? 0);
}

export function MemoryProvenance({
  item,
  profiles,
  close,
}: {
  item: AgentMemoryItem;
  profiles: AgentProfile[];
  close: () => void;
}) {
  const owner = profiles.find((profile) => profile.id === item.profile_id)?.name;
  const scope = owner ? `Bot ${owner}` : item.profile_id ? 'Bot no disponible' : 'Memoria general';
  const expired = item.status === 'active' && !!item.expires_at && item.expires_at <= Date.now();
  const confidence = expired
    ? 'Caducado'
    : item.confidence === 'confirmed'
      ? 'Confirmado'
      : item.confidence === 'inferred'
        ? 'Inferido'
        : '';
  const used = item.last_used_at ? new Date(item.last_used_at).toLocaleString('es') : '';
  return (
    <>
      <p className="text-2xs text-[var(--text-secondary)]">{memoryAuthor(item.source)}</p>
      <p className="text-2xs text-[var(--text-muted)]">
        {item.source.session_id && item.source.message_id ? (
          <MemoryOrigin session={item.source.session_id} message={item.source.message_id} close={close} />
        ) : (
          sourceText(item)
        )}
      </p>
      {!item.source.message_id &&
        (item.origin_sessions ?? (item.source.session_id ? [item.source.session_id] : [])).map((id) => (
          <p key={id} className="text-2xs">
            <MemoryOrigin session={id} close={close} />
          </p>
        ))}
      <MemoryEvidence source={item.source} />
      <MemoryDate item={item} />
      <p className="text-2xs text-[var(--text-muted)]">
        {LAYERS[memoryLayer(item)]} · {scope}
        {confidence && ` · ${confidence}`}
      </p>
      {used && (
        <p className="text-2xs text-[var(--text-muted)]">
          Seleccionado para el modelo {used}
          {item.last_used_version ? ` · v${item.last_used_version}` : ''}
          {item.last_used_session_id ? ` · chat ${item.last_used_session_id}` : ''}
        </p>
      )}
    </>
  );
}

export function inactiveReason(item: AgentMemoryItem): string {
  if (item.status === 'archived') return item.reason || 'Archivado';
  if (item.status === 'forgotten') return 'Olvidado · se conservan sus versiones';
  if (item.status === 'disabled') return 'Desactivado';
  if (item.status === 'superseded') return `Reemplazado: ${item.reason ?? 'hay una versión más reciente'}`;
  return `Suspendido: ${item.reason ?? 'revísalo antes de reutilizarlo'}`;
}
