import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import FormPanel from './FormPanel';
import { createReport } from './reportFixture';

describe('FormPanel', () => {
  it('shows the delete action and both editable title lines', () => {
    render(
      <FormPanel
        report={createReport()}
        hasChanges={false}
        busy={false}
        logoLeft={null}
        logoRight={null}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onDelete={vi.fn()}
        onLogoChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /eliminar informe/i })).toHaveClass('tr-form-action--danger');
    expect(screen.getByRole('button', { name: /título/i })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Limpieza y Desinfección de Reservorios y Cisternas')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Centro de Servicio Villa El Salvador')).toBeInTheDocument();
  });
});
