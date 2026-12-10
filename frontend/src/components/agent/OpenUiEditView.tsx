import { useContext, useMemo } from 'react';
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
      <p className="agent-openui__source">Revisión {snapshot.number}. El original se conserva en el chat.</p>
      <OpenUiDashboardSurface dashboard={snapshot.board} />
    </>
  );
}
