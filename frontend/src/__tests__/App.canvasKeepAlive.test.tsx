import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../App';
import { findSidebarTab } from './sidebarNav';
import { acknowledgeCanvasFlush, registerCanvasFlushOwner } from '../utils/ackCanvasFlush';

const { mockSupabase } = vi.hoisted(() => {
  const empty = { data: [] as unknown[], error: null };
  const queryResult = vi.fn(async () => empty);
  const returnThis = function (this: unknown) {
    return this;
  };
  const chain = {
    select: vi.fn(returnThis),
    insert: vi.fn(returnThis),
    update: vi.fn(returnThis),
    delete: vi.fn(returnThis),
    eq: vi.fn(returnThis),
    order: vi.fn(() => queryResult()),
    single: vi.fn(async () => ({ data: null, error: null })),
  };
  const channel = { on: vi.fn(returnThis), subscribe: vi.fn(() => ({})) };
  return {
    mockSupabase: {
      from: vi.fn(() => chain),
      rpc: vi.fn(async () => ({ data: [], error: null })),
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(),
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
    },
  };
});

vi.mock('../lib/supabase', () => ({ supabase: mockSupabase }));

vi.mock('../components/design', () => ({ default: () => <p>Design abierto</p> }));

vi.mock('../auth/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuth: () => ({
    user: {
      id: 'test',
      email: 'test@test.com',
      displayName: 'Test',
      isAdmin: true,
      createdAt: '',
    },
    loading: false,
    error: null,
    signIn: async () => ({ error: null }),
    signUp: async () => ({ error: null }),
    signOut: async () => {},
  }),
}));

async function requestQuitFlush() {
  const previousApi = window.electronAPI;
  const listeners = new Set<(method: string, params: unknown) => void | Promise<void>>();
  const canvasFlushAck = vi.fn(async () => ({ ok: true }));
  window.electronAPI = {
    ...previousApi!,
    onNotify: (callback) => {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    canvasFlushAck,
  };

  try {
    const { unmount } = render(<App />);
    expect(listeners.size).toBeGreaterThan(0);
    await act(async () => {
      await Promise.all([...listeners].map((notify) => notify('app.flush-canvas-before-quit', {})));
    });
    unmount();
    expect(listeners.size).toBe(0);
    return canvasFlushAck;
  } finally {
    window.electronAPI = previousApi;
  }
}

describe('App Canvas keep-alive', () => {
  it('rejects a missing or refused acknowledgement', async () => {
    const previous = window.electronAPI;
    try {
      window.electronAPI = { ...previous!, canvasFlushAck: undefined };
      await expect(acknowledgeCanvasFlush(true)).rejects.toThrow('no aceptó');
      window.electronAPI.canvasFlushAck = async () => ({ ok: false });
      await expect(acknowledgeCanvasFlush(true)).rejects.toThrow('no aceptó');
      window.electronAPI.canvasFlushAck = async () => ({ ok: true });
      await expect(acknowledgeCanvasFlush(false)).resolves.toBeUndefined();
    } finally {
      window.electronAPI = previous;
    }
  });

  it('acknowledges quit flush when Canvas has never been mounted', async () => {
    expect(await requestQuitFlush()).toHaveBeenCalledTimes(1);
  });

  it('leaves the quit flush ack to Canvas while it owns the flush', async () => {
    const release = registerCanvasFlushOwner();
    try {
      expect(await requestQuitFlush()).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it('reserves Ctrl+Shift+G for ungrouping only while Canvas is active', async () => {
    render(<App />);
    await import('../components/design');
    fireEvent.click(await findSidebarTab('Canvas'));
    const canvas = await screen.findByTestId('canvas-keep-alive', {}, { timeout: 15000 });
    const shortcut = () => fireEvent.keyDown(document.body, { key: 'G', code: 'KeyG', ctrlKey: true, shiftKey: true });
    await act(async () => { shortcut(); });
    expect(canvas).not.toHaveAttribute('inert');
    fireEvent.click(await findSidebarTab('Conversión'));
    await waitFor(() => expect(canvas).toHaveAttribute('inert'), { timeout: 8000 });
    shortcut();
    expect(await screen.findByText('Design abierto')).toBeVisible();
  }, 30000);

  it('keeps Canvas mounted when switching away and back', async () => {
    await import('../components/canvas');
    render(<App />);

    fireEvent.click(await findSidebarTab('Canvas'));
    expect(await screen.findByTestId('canvas-keep-alive', {}, { timeout: 15000 })).toBeInTheDocument();

    fireEvent.click(await findSidebarTab('Conversión'));
    await waitFor(
      () => {
        expect(screen.getByText(/Arrastra imágenes o videos aquí/i)).toBeInTheDocument();
      },
      { timeout: 8000 },
    );

    expect(screen.getByTestId('canvas-keep-alive')).toBeInTheDocument();

    fireEvent.click(await findSidebarTab('Canvas'));
    expect(screen.getByTestId('canvas-keep-alive')).toBeInTheDocument();
  }, 30000);

  it('unmounts Canvas after keep-alive idle timeout', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<App />);
      fireEvent.click(await findSidebarTab('Canvas'));
      expect(await screen.findByTestId('canvas-keep-alive', {}, { timeout: 15000 })).toBeInTheDocument();

      fireEvent.click(await findSidebarTab('Conversión'));
      await waitFor(() => {
        expect(screen.getByTestId('canvas-keep-alive')).toHaveClass('hidden');
      });

      await vi.advanceTimersByTimeAsync(60 * 1000 + 100);
      await waitFor(() => {
        expect(screen.queryByTestId('canvas-keep-alive')).not.toBeInTheDocument();
      });
    } finally {
      vi.useRealTimers();
    }
  }, 30000);
});
