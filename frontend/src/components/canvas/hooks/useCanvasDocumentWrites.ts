import { useCallback, useRef } from 'react';
import { apiRetryAfterMs } from '../../../api';

export function useCanvasDocumentWrites() {
  const deletingId = useRef<string | null>(null);
  const pendingWrites = useRef(new Map<string, Set<Promise<unknown>>>());
  const historyWrite = useRef<{ signature: string; promise: Promise<void>; retryAt: number } | null>(null);

  const writeHistoryOnce = useCallback((signature: string, write: () => Promise<void>) => {
    const previous = historyWrite.current;
    if (previous?.signature === signature && Date.now() < previous.retryAt) return previous.promise;
    const current = { signature, promise: write(), retryAt: Infinity };
    historyWrite.current = current;
    void current.promise.then(
      () => { current.retryAt = 0; },
      (err) => { current.retryAt = Date.now() + (apiRetryAfterMs(err) ?? 0); },
    );
    return current.promise;
  }, []);

  const trackDocumentWrite = useCallback(<Result>(docId: string, write: () => Promise<Result>) => {
    if (deletingId.current === docId) return undefined;
    const allWrites = pendingWrites.current;
    const writes = allWrites.get(docId) ?? new Set<Promise<unknown>>();
    allWrites.set(docId, writes);
    const pending = write();
    writes.add(pending);
    const remove = () => {
      writes.delete(pending);
      if (!writes.size) allWrites.delete(docId);
    };
    void pending.then(remove, remove);
    return pending;
  }, []);

  const beginDeletion = useCallback((docId: string) => {
    deletingId.current = docId;
    const writes = pendingWrites.current.get(docId);
    return {
      settledWrites: writes?.size ? Promise.allSettled(writes) : undefined,
      release: () => {
        deletingId.current = null;
      },
    };
  }, []);

  return { beginDeletion, trackDocumentWrite, writeHistoryOnce };
}
