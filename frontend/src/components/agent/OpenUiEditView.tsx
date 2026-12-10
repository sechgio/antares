import { useContext, useMemo } from 'react';
import CopyButton from './CopyButton';
import MarkdownCodeBlock from './MarkdownCodeBlock';
import { OpenUiDashboardSurface } from './OpenUiDashboardView';
import { OpenUiEditHistory } from './openUiEditHistory';
import { resolveOpenUiEdit } from './openUiEdits';

export default function OpenUiEditView({ source, messageId }: { source: string; messageId?: number }) {
  const history = useContext(OpenUiEditHistory);
  const snapshot = useMemo(() => resolveOpenUiEdit(source, history, messageId), [source, history, messageId]);
  if (!snapshot)
    return (
      <>
        <p role="status">
          No se aplicaron los cambios. Comprueba el nombre y la versión del tablero; si no está cargado, abre los
          mensajes anteriores.
        </p>
        <MarkdownCodeBlock lang="openui-edit" text={source} />
      </>
    );
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <p className="agent-openui__source">Revisión {snapshot.number}. El original se conserva en el chat.</p>
        <CopyButton
          className="!opacity-100"
          label="Copiar referencia para otro ajuste"
          text={`En ${JSON.stringify(snapshot.board.title)}, revisión ${snapshot.number}, cambia…`}
        />
      </div>
      <OpenUiDashboardSurface dashboard={snapshot.board} />
      <details className="agent-openui__source">
        <summary className="cursor-pointer">Ver cambios de esta revisión</summary>
        <MarkdownCodeBlock lang="openui-edit" text={source} />
      </details>
    </>
  );
}
