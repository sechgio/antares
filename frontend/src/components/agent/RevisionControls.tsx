import { useState } from 'react';
import { revisionDetail, revisionHistory } from '../../api/agentArtifactActions';
import { agentApi } from '../../api/agentApi';
import { diffLines } from './diffLines';
import { FileDiff } from './FileDiff';
import { errorMessage } from '../../utils/errors';
import MessageMarkdown from './MessageMarkdown';

type Revision = ReturnType<typeof revisionDetail>;
type Params = Parameters<typeof agentApi.agentArtifactAction>[0];

export function RevisionControls({
  request,
  onSaved,
}: {
  request: Pick<Params, 'session_id' | 'artifact_id' | 'file_index' | 'sha256'>;
  onSaved: (hash?: string) => void;
}) {
  const [versions, setVersions] = useState<ReturnType<typeof revisionHistory>>();
  const [current, setCurrent] = useState<Revision>();
  const [draft, edit] = useState<string>();
  const [past, setPast] = useState<Revision & { revision: number }>();
  const [error, fail] = useState('');
  const [busy, pending] = useState(false);
  async function run(work: () => Promise<void>) {
    pending(true);
    fail('');
    try {
      await work();
    } catch (e) {
      fail(errorMessage(e, 'No se pudo abrir o guardar la revisión'));
    } finally {
      pending(false);
    }
  }
  async function load() {
    const history = revisionHistory(await agentApi.agentArtifactAction({ ...request, action: 'versions' }));
    const data = revisionDetail(await agentApi.agentArtifactAction({ ...request, action: 'revision_detail' }));
    setVersions(history);
    setCurrent(data);
    edit(data.markdown ?? undefined);
  }
  async function compare(revision: number) {
    const data = await agentApi.agentArtifactAction({ ...request, action: 'revision_detail', revision });
    setPast({ ...revisionDetail(data), revision });
  }
  function currentHash() {
    const sha256 = request.sha256 ?? current?.sha256;
    if (!sha256) throw new Error('No se pudo comprobar la versión actual.');
    return sha256;
  }
  async function save(change: { action: 'restore'; revision: number } | { action: 'save_markdown'; markdown: string }) {
    const data = await agentApi.agentArtifactAction(
      change.action === 'restore' ? { ...request, ...change } : { ...request, ...change, sha256: currentHash() },
    );
    setVersions(undefined);
    setPast(undefined);
    onSaved(data.sha256);
  }
  const lines = past ? diffLines(past.detail ?? '', current?.detail ?? '') : [];
  return (
    <details
      className="space-y-2 p-2 text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open && !versions && !busy) void run(load);
      }}
    >
      <summary className="cursor-pointer">Versiones y edición</summary>
      {busy && <p role="status">Cargando…</p>}
      {error && <p role="alert">{error}</p>}
      {versions && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {versions.map((v) => (
              <button
                className="rounded border px-2 py-1"
                key={v.revision}
                disabled={busy}
                onClick={() => void run(() => compare(v.revision))}
              >
                Comparar v{v.revision}
              </button>
            ))}
          </div>
          {past && (
            <>
              <FileDiff
                change={{
                  hunks: [lines],
                  whole: true,
                  starts: [1],
                  added: lines.filter((l) => l.kind === 'add').length,
                  removed: lines.filter((l) => l.kind === 'remove').length,
                }}
              />
              <button
                className="underline"
                disabled={busy || draft !== current?.markdown}
                onClick={() => void run(() => save({ action: 'restore', revision: past.revision }))}
              >
                Restaurar v{past.revision}
              </button>
            </>
          )}
          {draft !== undefined && (
            <>
              <textarea
                aria-label="Editar Markdown"
                className="min-h-36 w-full rounded border bg-transparent p-2 font-mono"
                disabled={busy}
                value={draft}
                onChange={(event) => edit(event.target.value)}
              />
              <MessageMarkdown text={draft} />
              <button
                className="underline"
                disabled={busy || draft === current?.markdown || !draft.trim()}
                onClick={() => void run(() => save({ action: 'save_markdown', markdown: draft }))}
              >
                Guardar nueva versión
              </button>
            </>
          )}
        </>
      )}
    </details>
  );
}
