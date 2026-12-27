import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import CanvasPresenceBadge from '../editor/CanvasPresenceBadge';
import SyncStatusBadge from '../editor/SyncStatusBadge';

describe('SyncStatusBadge', () => {
  it('updates the badge as sync starts, fails, succeeds and becomes idle', () => {
    const { rerender, container } = render(<SyncStatusBadge status="syncing" />);
    expect(screen.getByLabelText('Sincronizando cambios en la nube')).toBeInTheDocument();

    rerender(<SyncStatusBadge status="error" />);
    expect(screen.getByLabelText('Error al sincronizar con la nube — reintentando')).toBeInTheDocument();

    rerender(<SyncStatusBadge status="synced" />);
    expect(screen.getByLabelText('Sincronizado con la nube')).toBeInTheDocument();

    rerender(<SyncStatusBadge status="idle" />);
    expect(container).toBeEmptyDOMElement();
  });
});

const collaborator = {
  userId: 'user-2',
  displayName: 'Luis Pérez',
  mode: 'editing' as const,
  presenceKey: 'user-2',
};

describe('CanvasPresenceBadge', () => {
  it('shows realtime status only after connecting and reports connection errors', () => {
    const { container, rerender } = render(<CanvasPresenceBadge collaborators={[]} status="idle" />);
    expect(container).toBeEmptyDOMElement();

    rerender(<CanvasPresenceBadge collaborators={[]} status="live" />);
    expect(screen.getByRole('status', { name: 'Canvas en vivo' })).toBeInTheDocument();

    rerender(<CanvasPresenceBadge collaborators={[]} status="error" />);
    expect(screen.getByRole('status', { name: 'Error de colaboración, reintentando' })).toBeInTheDocument();
  });

  it('keeps the collaborator count when the live channel goes offline', () => {
    const { rerender } = render(<CanvasPresenceBadge collaborators={[collaborator]} status="live" />);
    expect(screen.getByRole('status', { name: '1 colaborador conectado' })).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();

    rerender(<CanvasPresenceBadge collaborators={[collaborator]} status="offline" />);
    expect(screen.getByRole('status', { name: '1 colaborador conectado' })).toHaveAttribute('data-status', 'offline');
  });
});
