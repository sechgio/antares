import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { DialogProvider, useDialog } from './useDialog';
import Dialog from '../components/ui/Dialog';

function Harness({ onResult }: { onResult: (value: boolean) => void }): ReactNode {
  const { confirm } = useDialog();
  return (
    <button
      type="button"
      onClick={() => {
        void confirm({ title: '¿Salir sin guardar cambios?' }).then(onResult);
      }}
    >
      abrir
    </button>
  );
}

function setup(onResult: (value: boolean) => void) {
  return render(
    <DialogProvider>
      <Harness onResult={onResult} />
      <Dialog />
    </DialogProvider>,
  );
}

describe('ui/Dialog promise resolution', () => {
  it('resolves false when Escape closes the dialog', async () => {
    const results: boolean[] = [];
    setup((value) => results.push(value));

    fireEvent.click(screen.getByRole('button', { name: 'abrir' }));
    expect(await screen.findByRole('region', { name: '¿Salir sin guardar cambios?' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(results).toEqual([false]));
  });

  it('resolves false when working elsewhere', async () => {
    const results: boolean[] = [];
    setup((value) => results.push(value));

    fireEvent.click(screen.getByRole('button', { name: 'abrir' }));
    fireEvent.pointerDown(document.body);

    await waitFor(() => expect(results).toEqual([false]));
  });

  it('resolves true when the confirm button is pressed', async () => {
    const results: boolean[] = [];
    setup((value) => results.push(value));

    fireEvent.click(screen.getByRole('button', { name: 'abrir' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar' }));

    await waitFor(() => expect(results).toEqual([true]));
  });

  it('resolves false when the cancel button is pressed', async () => {
    const results: boolean[] = [];
    setup((value) => results.push(value));

    fireEvent.click(screen.getByRole('button', { name: 'abrir' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(results).toEqual([false]));
  });

  it('keeps the workspace usable with no modal or backdrop', () => {
    setup(() => {});
    const trigger = screen.getByRole('button', { name: 'abrir' });
    fireEvent.click(trigger);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('app-dialog-overlay')).not.toBeInTheDocument();
    expect(trigger).toBeEnabled();
    trigger.focus();
    expect(trigger).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('keeps a new confirmation open when it interrupts the previous exit animation', () => {
    vi.useFakeTimers();
    try {
      setup(() => {});
      const trigger = screen.getByRole('button', { name: 'abrir' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
      fireEvent.click(trigger);

      act(() => vi.advanceTimersByTime(200));
      expect(screen.getByRole('region', { name: '¿Salir sin guardar cambios?' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
