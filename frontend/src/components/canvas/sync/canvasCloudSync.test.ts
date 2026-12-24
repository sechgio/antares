import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { CanvasDocument } from '../types';
import {
  MAX_CLOUD_CANVAS_DOCUMENT_BYTES,
  markRemoteCanvasDeleted,
  pullCanvasDocument,
  pushCanvasDocumentResult,
  queueCanvasCloudDelete,
  queueCanvasCloudPush,
  syncCanvasDocuments,
  _resetCanvasPushQueueForTests,
} from './canvasCloudSync';
import { setCanvasQueueUser } from '../../../lib/canvasQueueOwner';
import { isNewer } from './syncCompare';
import { notifyPushHealth, subscribeCanvasPushHealth } from './pushHealth';
import {
  recordPendingCanvasDelete,
  recordPendingCanvasPush,
  clearPendingCanvasDelete,
  pendingCanvasPushes,
} from './pendingCloudOperations';
import { queueCanvasCloudPush as queuePushBeforeImport } from './cloudQueue';

const pushCanvasDocument = async (...args: Parameters<typeof pushCanvasDocumentResult>) =>
  (await pushCanvasDocumentResult(...args)).accepted;

const supabaseMock = vi.hoisted(() => {
  const responses: Array<
    { data: unknown; error: unknown } | Promise<{ data: unknown; error: unknown }>
  > = [];

  const chainable: Record<string, unknown> = {};

  for (const m of ['select', 'eq', 'in', 'is', 'order', 'range', 'maybeSingle', 'update', 'insert', 'upsert']) {
    chainable[m] = vi.fn(() => chainable);
  }

  chainable.then = (
    onFulfilled: ((v: unknown) => unknown) | undefined,
    onRejected?: ((e: unknown) => unknown) | undefined,
  ) => {
    const next = responses.shift() ?? { data: null, error: null };
    return Promise.resolve(next).then(onFulfilled, onRejected);
  };

  const from = vi.fn(() => chainable);
  const getSession = vi.fn();
  const rpc = vi.fn();

  return { responses, chainable, from, getSession, rpc };
});

const realtimeMock = vi.hoisted(() => ({
  broadcastCanvasDocumentSaved: vi.fn(async () => true),
}));

vi.mock('../../../api', () => ({
  api: {
    canvasList: vi.fn(),
    canvasGet: vi.fn(),
    canvasSave: vi.fn(),
    canvasDelete: vi.fn(),
  },
}));

vi.mock('../../../lib/supabase', () => ({
  supabase: {
    auth: { getSession: supabaseMock.getSession },
    from: supabaseMock.from,
    rpc: supabaseMock.rpc,
  },
}));

vi.mock('./canvasRealtime', () => realtimeMock);

import { api } from '../../../api';
import { boxCss } from '../__tests__/fixtures';


function makeDoc(overrides: Partial<CanvasDocument> = {}): CanvasDocument {
  return {
    version: 2,
    id: 'doc-1',
    name: 'Test',
    updatedAt: '2026-07-22T12:00:00Z',
    page: { widthMm: 210, heightMm: 297 },
    layers: [],
    fields: [],
    ...overrides,
  };
}

function enqueue(data: unknown, error: unknown = null): void {
  supabaseMock.responses.push({ data, error });
}

const confirmedAbsence = { category: 'NOT_FOUND', details: { local_absence_confirmed: true } };

function resetMocks(): void {
  setCanvasQueueUser('user-1');
  for (const id of JSON.parse(localStorage.getItem('antares:canvas:pending-deletes') || '[]')) clearPendingCanvasDelete(id);
  localStorage.clear();
  _resetCanvasPushQueueForTests();
  vi.mocked(api.canvasList).mockReset();
  vi.mocked(api.canvasGet).mockReset();
  vi.mocked(api.canvasSave).mockReset();
  vi.mocked(api.canvasDelete).mockReset();
  realtimeMock.broadcastCanvasDocumentSaved.mockReset();
  realtimeMock.broadcastCanvasDocumentSaved.mockResolvedValue(true);

  supabaseMock.responses.length = 0;
  supabaseMock.from.mockClear();
  supabaseMock.rpc.mockReset();
  supabaseMock.rpc.mockResolvedValue({ data: true, error: null });
  supabaseMock.getSession.mockReset();
  supabaseMock.getSession.mockResolvedValue({
    data: { session: { user: { id: 'user-1' } } },
  });

  for (const m of ['select', 'eq', 'in', 'is', 'order', 'range', 'maybeSingle', 'update', 'insert', 'upsert']) {
    (supabaseMock.chainable[m] as ReturnType<typeof vi.fn>).mockClear();
  }
}

describe('canvasCloudSync isNewer', () => {
  it('treats missing local as older', () => {
    expect(isNewer('2026-07-22T12:00:00.000Z', undefined)).toBe(true);
  });

  it('returns false when remote/local a is undefined', () => {
    expect(isNewer(undefined, '2026-07-22T12:00:00.000Z')).toBe(false);
  });

  it('compares ISO timestamps', () => {
    expect(isNewer('2026-07-22T13:00:00.000Z', '2026-07-22T12:00:00.000Z')).toBe(true);
    expect(isNewer('2026-07-22T12:00:00.000Z', '2026-07-22T13:00:00.000Z')).toBe(false);
    expect(isNewer('2026-07-22T12:00:00.000Z', '2026-07-22T12:00:00.000Z')).toBe(false);
  });

  it('rejects invalid remote timestamps', () => {
    expect(isNewer('not-a-date', '2026-07-22T12:00:00.000Z')).toBe(false);
  });
});

describe('syncCanvasDocuments', () => {
  beforeEach(resetMocks);

  it('drains pulls in bounded batches and keeps successful saves after a document fails', async () => {
    const docs = Array.from({ length: 17 }, (_, i) => makeDoc({ id: `doc-${i}` }));
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    enqueue(docs.map((doc) => ({ id: doc.id, updated_at: doc.updatedAt })));
    for (let offset = 0; offset < docs.length; offset += 4) {
      enqueue(docs.slice(offset, offset + 4).map((document) => ({ document, updated_at: document.updatedAt })));
    }
    let active = 0;
    let peak = 0;
    vi.mocked(api.canvasSave).mockImplementation(async (doc) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      if (doc.id === 'doc-2') throw new Error('Disco no disponible');
      return { ok: true };
    });
    const result = await syncCanvasDocuments();
    expect(peak).toBeLessThanOrEqual(4);
    expect(api.canvasSave).toHaveBeenCalledTimes(17);
    expect(result).toMatchObject({ pulled: 16, pullErrors: 1, skipped: false });
    expect(result.lastError).toContain('Disco no disponible');
    expect(supabaseMock.chainable.in).toHaveBeenCalledTimes(5);
    for (let offset = 0; offset < docs.length; offset += 4) {
      expect(supabaseMock.chainable.in).toHaveBeenCalledWith('id', docs.slice(offset, offset + 4).map((doc) => doc.id));
    }
  });

  it('loads every metadata page beyond the server row limit', async () => {
    const { listRemoteCanvasMeta } = await import('./canvasCloudSync');
    const rows = Array.from({ length: 1201 }, (_, i) => ({ id: `doc-${i}`, name: 'Doc', updated_at: '', deleted_at: null }));
    for (let offset = 0; offset < rows.length; offset += 200) enqueue(rows.slice(offset, offset + 200));
    await expect(listRemoteCanvasMeta()).resolves.toEqual(rows);
    expect(supabaseMock.chainable.range).toHaveBeenCalledTimes(7);
    expect(supabaseMock.chainable.range).toHaveBeenLastCalledWith(1200, 1399);
    expect(supabaseMock.chainable.order).toHaveBeenCalledWith('id');
  });

  it('continues pulling later batches when a remote batch fails', async () => {
    const docs = Array.from({ length: 5 }, (_, i) => makeDoc({ id: `doc-${i}` }));
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    enqueue(docs.map((doc) => ({ id: doc.id, updated_at: doc.updatedAt })));
    enqueue(null, { message: 'Sin conexión' });
    enqueue([{ document: docs[4], updated_at: docs[4].updatedAt }]);
    const result = await syncCanvasDocuments();
    expect(result).toMatchObject({ pulled: 1, pullErrors: 4, skipped: false });
    expect(api.canvasSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'doc-4' }), expect.anything());
  });

  it('preserves an editor that becomes dirty during a general sync pull', async () => {
    const local = makeDoc({ name: 'Local', updatedAt: '2026-07-01T00:00:00Z' });
    const remote = makeDoc({ updatedAt: '2026-07-22T12:00:00Z' });
    let dirty = false;
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [local] });
    enqueue([{ id: local.id, updated_at: remote.updatedAt }]);
    supabaseMock.responses.push(Promise.resolve().then(() => {
      dirty = true;
      return { data: [{ document: remote, updated_at: remote.updatedAt }], error: null };
    }));
    const result = await syncCanvasDocuments({
      openDocumentId: local.id, openDirty: false,
      getOpenState: () => ({ document: local, dirty }),
    });
    expect(result.pulled).toBe(0);
    expect(result.conflict?.localDoc.name).toBe('Local');
    expect(api.canvasSave).not.toHaveBeenCalled();
  });

  it('skips a general sync pull whose disk revision changed', async () => {
    const local = makeDoc({ updatedAt: '2026-07-01T00:00:00Z' });
    const remote = makeDoc({ updatedAt: '2026-07-22T12:00:00Z' });
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [local] });
    vi.mocked(api.canvasSave).mockRejectedValue({ category: 'RESOURCE_LOCKED' });
    enqueue([{ id: local.id, updated_at: remote.updatedAt }]);
    enqueue([{ document: remote, updated_at: remote.updatedAt }]);
    const result = await syncCanvasDocuments({ openDocumentId: local.id });
    expect(result).toMatchObject({ pulled: 0, skipped: false });
    expect(result.reloadOpenId).toBeUndefined();
    expect(api.canvasSave).toHaveBeenCalledWith(expect.any(Object), {
      touch: false, slim: true, expectedUpdatedAt: local.updatedAt,
    });
  });

  it('pulls remote doc when remote is newer and sets reloadOpenId', async () => {
    const localDoc = { id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'New',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };
    const pulledDoc = makeDoc({ id: 'doc-1', name: 'New', updatedAt: '2026-07-22T12:00:00Z' });

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasSave).mockResolvedValue({ document: pulledDoc });

    enqueue([remoteMeta]);
    enqueue([{ document: pulledDoc, updated_at: '2026-07-22T12:00:00Z' }]);

    const result = await syncCanvasDocuments({
      openDocumentId: 'doc-1',
      openDirty: false,
    });

    expect(result.pulled).toBe(1);
    expect(result.reloadOpenId).toBe('doc-1');
    expect(supabaseMock.from).toHaveBeenCalledWith('canvas_documents');
    expect(supabaseMock.chainable.in).toHaveBeenCalledWith('id', ['doc-1']);
    expect(supabaseMock.chainable.is).toHaveBeenCalledWith('deleted_at', null);
    expect(vi.mocked(api.canvasSave)).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'doc-1',
        name: 'New',
        updatedAt: '2026-07-22T12:00:00Z',
      }),
      { touch: false, slim: true, expectedUpdatedAt: localDoc.updatedAt },
    );
  });

  it('does not pull when openDirty is true (open doc is dirty)', async () => {
    const localDoc = { id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'New',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };
    const remoteDoc = makeDoc({ id: 'doc-1', name: 'New', updatedAt: '2026-07-22T12:00:00Z' });
    const localFull = makeDoc({ id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' });

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({ document: localFull });

    enqueue([remoteMeta]);
    enqueue([{ document: remoteDoc, updated_at: '2026-07-22T12:00:00Z' }]);

    const result = await syncCanvasDocuments({
      openDocumentId: 'doc-1',
      openDirty: true,
    });

    expect(result.pulled).toBe(0);
    expect(result.reloadOpenId).toBeUndefined();
    expect(result.conflict).toBeDefined();
    expect(result.conflict!.remoteDoc.name).toBe('New');
    expect(result.conflict!.localDoc.name).toBe('Old');
    expect(vi.mocked(api.canvasSave)).not.toHaveBeenCalled();
  });

  it('prefers SyncOptions.openDocument for conflict.localDoc over disk', async () => {
    const localDoc = { id: 'doc-1', name: 'Disk', updatedAt: '2026-07-01T00:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'New',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };
    const remoteDoc = makeDoc({ id: 'doc-1', name: 'New', updatedAt: '2026-07-22T12:00:00Z' });
    const diskFull = makeDoc({ id: 'doc-1', name: 'Disk', updatedAt: '2026-07-01T00:00:00Z' });
    const memoryDoc = makeDoc({
      id: 'doc-1',
      name: 'Unsaved memory',
      updatedAt: '2026-07-01T00:00:00Z',
    });

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({ document: diskFull });

    enqueue([remoteMeta]);
    enqueue([{ document: remoteDoc, updated_at: '2026-07-22T12:00:00Z' }]);

    const result = await syncCanvasDocuments({
      openDocumentId: 'doc-1',
      openDocument: memoryDoc,
      openDirty: true,
    });

    expect(result.conflict).toBeDefined();
    expect(result.conflict!.localDoc.name).toBe('Unsaved memory');
    expect(vi.mocked(api.canvasGet)).not.toHaveBeenCalled();
  });

  it('reports remoteDeleted conflict when open doc is dirty and remote is deleted', async () => {
    const localDoc = { id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' };
    const localFull = makeDoc({ id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' });
    const remoteMeta = {
      id: 'doc-1',
      name: 'Old',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: '2026-07-22T12:00:00Z',
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({ document: localFull });

    enqueue([remoteMeta]);

    const result = await syncCanvasDocuments({
      openDocumentId: 'doc-1',
      openDirty: true,
    });

    expect(result.deletedLocal).toBe(0);
    expect(result.reloadOpenId).toBeUndefined();
    expect(vi.mocked(api.canvasDelete)).not.toHaveBeenCalled();
    expect(result.conflict).toMatchObject({
      remoteDeleted: true,
      remoteDoc: null,
      remoteUpdatedAt: '2026-07-22T12:00:00Z',
    });
    expect(result.conflict!.localDoc.name).toBe('Old');
  });

  it('surfaces conflict for open doc soft-delete even when openDirty is false', async () => {
    const localDoc = { id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' };
    const localFull = makeDoc({ id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' });
    const remoteMeta = {
      id: 'doc-1',
      name: 'Old',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: '2026-07-22T12:00:00Z',
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({ document: localFull });

    enqueue([remoteMeta]);

    const result = await syncCanvasDocuments({
      openDocumentId: 'doc-1',
      openDirty: false,
    });

    expect(result.deletedLocal).toBe(0);
    expect(result.reloadOpenId).toBeUndefined();
    expect(vi.mocked(api.canvasDelete)).not.toHaveBeenCalled();
    expect(result.conflict).toMatchObject({
      remoteDeleted: true,
      remoteDoc: null,
      remoteUpdatedAt: '2026-07-22T12:00:00Z',
    });
    expect(result.conflict!.localDoc.name).toBe('Old');
  });

  it('deletes local doc when remote is deleted and it is not the open doc', async () => {
    const localDoc = { id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'Old',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: '2026-07-22T12:00:00Z',
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasDelete).mockResolvedValue({ success: true, deleted_id: 'doc-1' });

    enqueue([remoteMeta]);

    const result = await syncCanvasDocuments({});

    expect(result.deletedLocal).toBe(1);
    expect(vi.mocked(api.canvasDelete)).toHaveBeenCalledWith('doc-1');
  });

  it('pushes local doc when local is newer than remote', async () => {
    const localDoc = { id: 'doc-1', name: 'New', updatedAt: '2026-07-22T13:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'Old',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({
      document: makeDoc({ id: 'doc-1', name: 'New', updatedAt: '2026-07-22T13:00:00Z' }),
    });

    enqueue([remoteMeta]);
    enqueue({ updated_at: '2026-07-22T12:00:00Z', deleted_at: null });
    enqueue(null);

    const result = await syncCanvasDocuments({});

    expect(result.pushed).toBe(1);
    expect(vi.mocked(api.canvasGet)).toHaveBeenCalledWith('doc-1');
    expect(realtimeMock.broadcastCanvasDocumentSaved).toHaveBeenCalledWith({
      type: 'document_saved',
      documentId: 'doc-1',
      updatedAt: '2026-07-22T13:00:00Z',
      updatedBy: 'user-1',
    });
  });

  it('does not push when local and remote have equal timestamps', async () => {
    const localDoc = { id: 'doc-1', name: 'Same', updatedAt: '2026-07-22T12:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'Same',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });

    enqueue([remoteMeta]);

    const result = await syncCanvasDocuments({});

    expect(result.pushed).toBe(0);
    expect(vi.mocked(api.canvasGet)).not.toHaveBeenCalled();
  });

  it('pushes legacy local doc without updatedAt when remote row exists', async () => {
    const localDoc = { id: 'doc-legacy', name: 'Legacy', updatedAt: '' };
    const remoteMeta = {
      id: 'doc-legacy',
      name: 'Remote',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({
      document: makeDoc({ id: 'doc-legacy', name: 'Legacy', updatedAt: '' }),
    });

    enqueue([remoteMeta]);
    enqueue([
      {
        document: makeDoc({ id: 'doc-legacy', name: 'Legacy', updatedAt: '' }),
        updated_at: '2026-07-22T12:00:00Z',
      },
    ]);
    enqueue({ updated_at: '2026-07-22T12:00:00Z', deleted_at: null });
    enqueue(null);

    const result = await syncCanvasDocuments({});

    expect(result.pushed).toBe(1);
    expect(vi.mocked(api.canvasGet)).toHaveBeenCalledWith('doc-legacy');
  });

  it('does not push when local updatedAt is older than remote', async () => {
    const localDoc = { id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'New',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    enqueue([remoteMeta]);

    const result = await syncCanvasDocuments({});

    expect(result.pushed).toBe(0);
    expect(vi.mocked(api.canvasGet)).not.toHaveBeenCalled();
  });

  it('does not push when remote is deleted and open doc is dirty (conflict instead)', async () => {
    const localDoc = { id: 'doc-1', name: 'Edited', updatedAt: '2026-07-22T11:00:00Z' };
    const localFull = makeDoc({ id: 'doc-1', name: 'Edited', updatedAt: '2026-07-22T11:00:00Z' });
    const remoteMeta = {
      id: 'doc-1',
      name: 'Old',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: '2026-07-22T12:00:00Z',
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({ document: localFull });

    enqueue([remoteMeta]);

    const result = await syncCanvasDocuments({
      openDocumentId: 'doc-1',
      openDirty: true,
    });

    expect(result.pushed).toBe(0);
    expect(result.deletedLocal).toBe(0);
    expect(vi.mocked(api.canvasGet)).toHaveBeenCalledWith('doc-1');
    expect(result.conflict?.remoteDeleted).toBe(true);
  });

  it('surfaces push errors in SyncResult when pushCanvasDocument throws', async () => {
    const localDoc = { id: 'doc-1', name: 'New', updatedAt: '2026-07-22T13:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'Old',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({
      document: makeDoc({ id: 'doc-1', name: 'New', updatedAt: '2026-07-22T13:00:00Z' }),
    });

    enqueue([remoteMeta]);
    enqueue({ updated_at: '2026-07-22T12:00:00Z', deleted_at: null });
    supabaseMock.rpc.mockRejectedValueOnce(new Error('RLS denied'));

    const result = await syncCanvasDocuments({});

    expect(result.pushErrors).toBe(1);
    expect(result.lastError).toContain('RLS denied');
    expect(result.pushed).toBe(0);
  });

  it('keeps a local doc newer than the remote tombstone (no delete, no conflict)', async () => {
    const localDoc = { id: 'doc-1', name: 'Edited', updatedAt: '2026-07-22T13:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'Old',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: '2026-07-22T12:00:00Z',
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    enqueue([remoteMeta]);

    const result = await syncCanvasDocuments({
      openDocumentId: 'doc-1',
      openDirty: false,
    });

    expect(result.deletedLocal).toBe(0);
    expect(result.conflict).toBeUndefined();
    expect(vi.mocked(api.canvasDelete)).not.toHaveBeenCalled();
  });

  it('surfaces a rejected push (remote newer) as pushErrors instead of silent success', async () => {
    const localDoc = { id: 'doc-1', name: 'New', updatedAt: '2026-07-22T13:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'Old',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({
      document: makeDoc({ id: 'doc-1', name: 'New', updatedAt: '2026-07-22T13:00:00Z' }),
    });

    enqueue([remoteMeta]);
    supabaseMock.rpc.mockResolvedValueOnce({ data: false, error: null });

    const result = await syncCanvasDocuments({});

    expect(result.pushed).toBe(0);
    expect(result.pushErrors).toBe(1);
    expect(result.lastError).toBeTruthy();
    expect(realtimeMock.broadcastCanvasDocumentSaved).not.toHaveBeenCalled();
  });

  it('coalesces a retry after sync-in-flight skip', async () => {
    let releaseSession!: (value: unknown) => void;
    const gate = new Promise((resolve) => {
      releaseSession = resolve;
    });
    supabaseMock.getSession
      .mockImplementationOnce(() => gate)
      .mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    enqueue([]);
    enqueue([]);

    const first = syncCanvasDocuments({ openDocumentId: 'doc-a', openDirty: false });
    await Promise.resolve();
    await Promise.resolve();

    const skipped = await syncCanvasDocuments({ openDocumentId: 'doc-b', openDirty: true });
    expect(skipped).toMatchObject({ skipped: true, reason: 'sync-in-flight' });

    releaseSession({ data: { session: { user: { id: 'user-1' } } } });
    await first;

    await vi.waitFor(() => {
      expect(supabaseMock.getSession.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it('invokes followUp with the coalesced retry result (not skipped)', async () => {
    let releaseSession!: (value: unknown) => void;
    const gate = new Promise((resolve) => {
      releaseSession = resolve;
    });
    supabaseMock.getSession
      .mockImplementationOnce(() => gate)
      .mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    enqueue([]);
    enqueue([]);

    const followUp = vi.fn();
    const first = syncCanvasDocuments({ openDocumentId: 'doc-a', openDirty: false });
    await Promise.resolve();
    await Promise.resolve();

    const skipped = await syncCanvasDocuments({
      openDocumentId: 'doc-b',
      openDirty: false,
      followUp,
    });
    expect(skipped.skipped).toBe(true);

    releaseSession({ data: { session: { user: { id: 'user-1' } } } });
    await first;

    await vi.waitFor(() => {
      expect(followUp).toHaveBeenCalled();
    });
    const followArg = followUp.mock.calls[0][0];
    expect(followArg.skipped).toBe(false);
    expect(supabaseMock.getSession.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('followUp receives conflict from the coalesced retry', async () => {
    let releaseSession!: (value: unknown) => void;
    const gate = new Promise((resolve) => {
      releaseSession = resolve;
    });
    supabaseMock.getSession
      .mockImplementationOnce(() => gate)
      .mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });

    const localDoc = { id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'New',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };
    const remoteDoc = makeDoc({ id: 'doc-1', name: 'New', updatedAt: '2026-07-22T12:00:00Z' });
    const localFull = makeDoc({ id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' });

    vi.mocked(api.canvasList)
      .mockResolvedValueOnce({ documents: [] })
      .mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasGet).mockResolvedValue({ document: localFull });

    enqueue([]);
    enqueue([remoteMeta]);
    enqueue([{ document: remoteDoc, updated_at: '2026-07-22T12:00:00Z' }]);

    const followUp = vi.fn();
    const first = syncCanvasDocuments({ openDocumentId: 'other', openDirty: false });
    await Promise.resolve();
    await Promise.resolve();

    await syncCanvasDocuments({
      openDocumentId: 'doc-1',
      openDirty: true,
      followUp,
    });

    releaseSession({ data: { session: { user: { id: 'user-1' } } } });
    await first;

    await vi.waitFor(() => {
      expect(followUp).toHaveBeenCalled();
    });
    expect(followUp.mock.calls[0][0].conflict).toBeDefined();
  });

  it('without overlap returns a non-skipped result (caller applies side-effects)', async () => {
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    enqueue([]);
    const followUp = vi.fn();
    const result = await syncCanvasDocuments({
      openDocumentId: 'doc-a',
      openDirty: false,
      followUp,
    });
    expect(result.skipped).toBe(false);
    expect(followUp).not.toHaveBeenCalled();
  });

  it('guarded: does NOT overwrite an existing local doc with a newer remote', async () => {
    const localDoc = { id: 'doc-1', name: 'Old', updatedAt: '2026-07-01T00:00:00Z' };
    const remoteMeta = {
      id: 'doc-1',
      name: 'New',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    enqueue([remoteMeta]);

    const result = await syncCanvasDocuments({ guarded: true, openDocumentId: 'doc-other', openDirty: false });

    expect(result.pulled).toBe(0);
    expect(vi.mocked(api.canvasSave)).not.toHaveBeenCalled();
  });

  it('guarded: DOES pull a remote doc that has no local counterpart', async () => {
    const localDoc = { id: 'doc-a', name: 'A', updatedAt: '2026-07-01T00:00:00Z' };
    const remoteMeta = {
      id: 'doc-remote',
      name: 'RemoteOnly',
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    };
    const pulledDoc = makeDoc({ id: 'doc-remote', name: 'RemoteOnly', updatedAt: '2026-07-22T12:00:00Z' });

    vi.mocked(api.canvasList).mockResolvedValue({ documents: [localDoc] });
    vi.mocked(api.canvasSave).mockResolvedValue({ document: pulledDoc });
    enqueue([remoteMeta]);
    enqueue([{ document: pulledDoc, updated_at: '2026-07-22T12:00:00Z' }]);

    const result = await syncCanvasDocuments({ guarded: true, openDocumentId: 'doc-a', openDirty: false });

    expect(result.pulled).toBe(1);
    expect(vi.mocked(api.canvasSave)).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'doc-remote' }),
      { touch: false, slim: true, expectedUpdatedAt: '' },
    );
  });
});

describe('opChain push serialization', () => {
  beforeEach(resetMocks);

  it('keeps a refused deletion pending without blocking other incoming or outgoing documents', async () => {
    const incoming = makeDoc({ id: 'incoming' });
    const outgoing = makeDoc({ id: 'outgoing' });
    recordPendingCanvasDelete('refused');
    vi.mocked(api.canvasGet).mockImplementation(async (id) => {
      if (id === outgoing.id) return { document: outgoing };
      throw confirmedAbsence;
    });
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [outgoing] });
    supabaseMock.rpc.mockImplementation(async (method, params) =>
      method === 'canvas_delete_document_lww_v2' && params.p_id === 'refused'
        ? { data: null, error: { message: 'Solo el creador puede eliminarlo' } }
        : { data: true, error: null },
    );
    enqueue([{ id: incoming.id, updated_at: incoming.updatedAt }]);
    enqueue([{ document: incoming, updated_at: incoming.updatedAt }]);

    expect(await syncCanvasDocuments()).toMatchObject({ skipped: false, pulled: 1, pushed: 1, pushErrors: 1 });
    await expect(queueCanvasCloudPush(outgoing)).resolves.toBeUndefined();
    await expect(queueCanvasCloudDelete('allowed')).resolves.toBeUndefined();
    expect(localStorage.getItem('antares:canvas:pending-deletes')).toBe('["refused"]');

    supabaseMock.rpc.mockResolvedValue({ data: true, error: null });
    await expect(queueCanvasCloudDelete('refused')).resolves.toBeUndefined();
    expect(localStorage.getItem('antares:canvas:pending-deletes')).toBeNull();
  });

  it('never claims existing ownerless uploads or deletions on sign-in', async () => {
    const legacy = makeDoc({ id: 'legacy' });
    localStorage.setItem('antares:canvas:pending-pushes', JSON.stringify([{ id: legacy.id }]));
    localStorage.setItem('antares:canvas:pending-deletes', '["old-delete"]');
    vi.mocked(api.canvasGet).mockImplementation(async (id) => {
      if (id === 'old-delete') throw confirmedAbsence;
      return { document: legacy };
    });
    setCanvasQueueUser('user-1');
    await expect(queueCanvasCloudPush(makeDoc({ id: 'mine' }))).rejects.toThrow(/cuenta/);
    expect(supabaseMock.rpc).toHaveBeenCalledTimes(1);
    expect(supabaseMock.rpc.mock.calls[0]?.[1]).toMatchObject({ p_document: { id: 'mine' } });
    expect(pendingCanvasPushes().map((item) => item.id)).toEqual(['legacy']);
    expect(localStorage.getItem('antares:canvas:pending-deletes')).toBe('["old-delete"]');
    expect(localStorage.getItem('antares:canvas:pending-owner:legacy')).toBeNull();
    expect(localStorage.getItem('antares:canvas:pending-owner:old-delete')).toBeNull();
    await expect(queueCanvasCloudPush(legacy)).rejects.toThrow(/cuenta/);
  });

  it('recovers pending operations created while signed out when the account signs in', () => {
    setCanvasQueueUser(null);
    recordPendingCanvasPush({ id: 'offline-push' });
    recordPendingCanvasDelete('offline-delete');
    expect(localStorage.getItem('antares:canvas:pending-owner:offline-push')).toBe('__local__');
    setCanvasQueueUser('user-1');
    expect(localStorage.getItem('antares:canvas:pending-owner:offline-push')).toBe('user-1');
    expect(localStorage.getItem('antares:canvas:pending-owner:offline-delete')).toBe('user-1');
  });

  it('keeps an ownerless legacy entry local while accepting later explicit updates', () => {
    localStorage.setItem('antares:canvas:pending-pushes', JSON.stringify([{ id: 'legacy' }]));
    setCanvasQueueUser('user-1');
    expect(() => recordPendingCanvasPush({ id: 'legacy', options: { forceResurrect: true } })).not.toThrow();
    expect(localStorage.getItem('antares:canvas:pending-owner:legacy')).toBeNull();
    expect(pendingCanvasPushes()).toEqual([{ id: 'legacy', options: { forceResurrect: true } }]);
  });

  it('holds offline uploads for their author while letting another account sync its own document', async () => {
    const original = makeDoc();
    const other = makeDoc({ id: 'doc-2' });
    try {
      setCanvasQueueUser('user-1');
      recordPendingCanvasPush({ id: original.id });
      vi.mocked(api.canvasGet).mockResolvedValue({ document: original });
      setCanvasQueueUser('user-2');
      supabaseMock.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-2' } } } });
      await expect(queueCanvasCloudPush(other)).rejects.toThrow('otra cuenta');
      expect(supabaseMock.rpc).toHaveBeenCalledTimes(1);
      expect(supabaseMock.rpc.mock.calls[0]?.[1]).toMatchObject({ p_document: { id: other.id } });
      expect(pendingCanvasPushes().map((item) => item.id)).toEqual([original.id]);

      setCanvasQueueUser('user-1');
      supabaseMock.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });
      await queueCanvasCloudPush(original);
      expect(pendingCanvasPushes()).toEqual([]);
      expect(supabaseMock.rpc).toHaveBeenCalledTimes(2);
    } finally {
      setCanvasQueueUser(null);
    }
  });

  it('keeps a failed deletion for the account that requested it', async () => {
    vi.mocked(api.canvasGet).mockRejectedValue(confirmedAbsence);
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    supabaseMock.rpc.mockRejectedValueOnce(new Error('offline'));
    await expect(queueCanvasCloudDelete('doc-1')).rejects.toThrow('offline');
    supabaseMock.rpc.mockClear();
    supabaseMock.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-2' } } } });
    enqueue([]);
    await syncCanvasDocuments();
    expect(supabaseMock.rpc).not.toHaveBeenCalled();
    expect(localStorage.getItem('antares:canvas:pending-deletes')).toBe('["doc-1"]');
    supabaseMock.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });
    enqueue([]);
    await syncCanvasDocuments();
    expect(supabaseMock.rpc).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('antares:canvas:pending-deletes')).toBeNull();
  });

  it('replays an offline deletion after a restart before importing remote documents', async () => {
    supabaseMock.getSession.mockResolvedValue({ data: { session: null } });
    await queueCanvasCloudDelete('doc-1');
    expect(JSON.parse(localStorage.getItem('antares:canvas:pending-deletes') || '[]')).toEqual(['doc-1']);
    _resetCanvasPushQueueForTests();
    supabaseMock.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    vi.mocked(api.canvasGet).mockRejectedValue(confirmedAbsence);
    enqueue([{ id: 'doc-1', updated_at: '2026-07-22T12:00:00Z', deleted_at: '2026-07-22T12:00:00Z' }]);
    const result = await syncCanvasDocuments();
    expect(result.pulled).toBe(0);
    expect(api.canvasSave).not.toHaveBeenCalled();
    expect(supabaseMock.rpc).toHaveBeenCalledWith('canvas_delete_document_lww_v2', expect.objectContaining({ p_id: 'doc-1' }));
    expect(localStorage.getItem('antares:canvas:pending-deletes')).toBeNull();
  });

  it('retains the deletion when the server fails and excludes it from a pull already in flight', async () => {
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    vi.mocked(api.canvasGet).mockRejectedValue(confirmedAbsence);
    enqueue([{ id: 'doc-1', updated_at: '2026-07-22T12:00:00Z' }]);
    let release!: (response: { data: unknown; error: null }) => void;
    supabaseMock.responses.push(new Promise((resolve) => { release = resolve; }));
    const sync = syncCanvasDocuments();
    await vi.waitFor(() => expect(supabaseMock.responses).toHaveLength(0));
    supabaseMock.rpc.mockRejectedValueOnce(new Error('offline'));
    const deletion = queueCanvasCloudDelete('doc-1');
    const rejected = expect(deletion).rejects.toThrow('offline');
    release({ data: [{ document: makeDoc(), updated_at: '2026-07-22T12:00:00Z' }], error: null });
    await sync;
    await rejected;
    expect(api.canvasSave).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('antares:canvas:pending-deletes') || '[]')).toEqual(['doc-1']);
  });

  it('reads the pending deletion queue once per catalog scan', async () => {
    const docs = Array.from({ length: 100 }, (_, i) => makeDoc({ id: `doc-${i}` }));
    vi.mocked(api.canvasList).mockResolvedValue({ documents: docs });
    enqueue(docs.map((doc) => ({ id: doc.id, updated_at: doc.updatedAt })));
    const read = vi.spyOn(Storage.prototype, 'getItem');
    try {
      expect(await syncCanvasDocuments()).toMatchObject({ skipped: false, pulled: 0, pushed: 0 });
      const reads = read.mock.calls.filter(([key]) => key === 'antares:canvas:pending-deletes');
      expect(reads).toHaveLength(4);
    } finally {
      read.mockRestore();
    }
  });

  it('sees a pending deletion added while applying a remote deletion', async () => {
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [makeDoc({ id: 'removed' })] });
    vi.mocked(api.canvasDelete).mockImplementation(async (id) => {
      recordPendingCanvasDelete('doc-1', true);
      return { success: true, deleted_id: id };
    });
    enqueue([
      { id: 'removed', updated_at: '2026-07-23T12:00:00Z', deleted_at: '2026-07-23T12:00:00Z' },
      { id: 'doc-1', updated_at: '2026-07-22T12:00:00Z' },
    ]);
    expect(await syncCanvasDocuments()).toMatchObject({ skipped: false, deletedLocal: 1, pulled: 0 });
    expect(supabaseMock.chainable.in).not.toHaveBeenCalled();
  });

  it('does not send a prepared deletion while the document still exists locally', async () => {
    vi.mocked(api.canvasGet).mockResolvedValue({ document: makeDoc() });
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [makeDoc()] });
    recordPendingCanvasDelete('doc-1', true);
    enqueue([{ id: 'doc-1', updated_at: '2026-07-22T12:00:00Z' }]);
    await syncCanvasDocuments();
    expect(supabaseMock.rpc).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('antares:canvas:pending-deletes') || '[]')).toEqual(['doc-1']);
  });

  it('preserves the cloud copy and pending save when deletion replay cannot confirm local absence', async () => {
    const doc = makeDoc();
    recordPendingCanvasPush({ id: doc.id });
    vi.mocked(api.canvasGet).mockRejectedValue({ category: 'NOT_FOUND' });
    try {
      await queueCanvasCloudDelete(doc.id);
      expect(supabaseMock.rpc).not.toHaveBeenCalled();
      expect(pendingCanvasPushes()).toEqual([{ id: doc.id }]);

      await queueCanvasCloudPush(makeDoc({ id: 'unrelated' }));
      expect(supabaseMock.rpc.mock.calls.map(([method]) => method)).toEqual(['canvas_push_document_lww_v2']);
      expect(pendingCanvasPushes()).toEqual([{ id: doc.id }]);

      vi.mocked(api.canvasGet).mockResolvedValue({ document: doc });
      await queueCanvasCloudPush(makeDoc({ id: 'unrelated' }));
      expect(supabaseMock.rpc).toHaveBeenCalledWith('canvas_push_document_lww_v2', expect.objectContaining({
        p_document: expect.objectContaining({ id: doc.id, updatedAt: doc.updatedAt }),
      }));
      expect(supabaseMock.rpc.mock.calls.map(([method]) => method)).not.toContain('canvas_delete_document_lww_v2');
      expect(localStorage.getItem('antares:canvas:pending-deletes')).toBeNull();
      expect(pendingCanvasPushes()).toEqual([]);
    } finally {
      _resetCanvasPushQueueForTests();
    }
  });

  it('keeps retrying an offline deletion until a session returns', async () => {
    vi.useFakeTimers();
    try {
      supabaseMock.getSession.mockResolvedValue({ data: { session: null } });
      await queueCanvasCloudDelete('doc-1');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(supabaseMock.rpc).not.toHaveBeenCalled();
      supabaseMock.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });
      vi.mocked(api.canvasGet).mockRejectedValue(confirmedAbsence);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(supabaseMock.rpc).toHaveBeenCalledWith('canvas_delete_document_lww_v2', expect.objectContaining({ p_id: 'doc-1' }));
      expect(localStorage.getItem('antares:canvas:pending-deletes')).toBeNull();
    } finally {
      _resetCanvasPushQueueForTests();
      vi.useRealTimers();
    }
  });

  it('runs queued push only after coalesced sync retry finishes', async () => {
    const events: string[] = [];
    let releaseSession!: (value: unknown) => void;
    const gate = new Promise((resolve) => {
      releaseSession = resolve;
    });
    supabaseMock.getSession
      .mockImplementationOnce(() => gate)
      .mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });

    vi.mocked(api.canvasList).mockImplementation(async () => {
      events.push('list');
      return { documents: [] };
    });
    enqueue([]);
    enqueue([]);

    supabaseMock.rpc.mockImplementation(async (name: string) => {
      if (name === 'canvas_push_document_lww_v2') events.push('push-rpc');
      return { data: true, error: null };
    });

    const first = syncCanvasDocuments({ openDocumentId: 'doc-a', openDirty: false });
    await Promise.resolve();
    await Promise.resolve();

    queueCanvasCloudPush(makeDoc({ id: 'doc-push' }));

    const skipped = await syncCanvasDocuments({ openDocumentId: 'doc-b', openDirty: true });
    expect(skipped.skipped).toBe(true);

    releaseSession({ data: { session: { user: { id: 'user-1' } } } });
    await first;

    await vi.waitFor(() => {
      expect(events.filter((e) => e === 'list')).toHaveLength(2);
      expect(events).toContain('push-rpc');
    });
    const firstList = events.indexOf('list');
    const secondList = events.indexOf('list', firstList + 1);
    const pushAt = events.indexOf('push-rpc');
    expect(secondList).toBeGreaterThan(firstList);
    expect(pushAt).toBeGreaterThan(secondList);
  });

  it('serializes two queued pushes (second waits for first)', async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callCount = 0;
    supabaseMock.rpc.mockImplementation(async (name: string, params: { p_document?: { id: string } }) => {
      if (name !== 'canvas_push_document_lww_v2') return { data: true, error: null };
      callCount += 1;
      events.push(`rpc:${params.p_document?.id}`);
      if (callCount === 1) await firstGate;
      return { data: true, error: null };
    });

    queueCanvasCloudPush(makeDoc({ id: 'doc-1', updatedAt: '2026-07-22T12:00:00Z' }));
    queueCanvasCloudPush(makeDoc({ id: 'doc-2', updatedAt: '2026-07-22T12:00:00Z' }));

    await vi.waitFor(() => {
      expect(events).toEqual(['rpc:doc-1']);
    });

    releaseFirst();
    await vi.waitFor(() => {
      expect(events).toEqual(['rpc:doc-1', 'rpc:doc-2']);
    });
  });

  it('flushes a push queued while the previous batch is in flight', async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callCount = 0;
    supabaseMock.rpc.mockImplementation(async (name: string, params: { p_document?: { id: string } }) => {
      if (name !== 'canvas_push_document_lww_v2') return { data: true, error: null };
      callCount += 1;
      events.push(`rpc:${params.p_document?.id}`);
      if (callCount === 1) await firstGate;
      return { data: true, error: null };
    });

    const first = queueCanvasCloudPush(makeDoc({ id: 'doc-in-flight-1' }));
    await vi.waitFor(() => {
      expect(events).toEqual(['rpc:doc-in-flight-1']);
    });
    const second = queueCanvasCloudPush(makeDoc({ id: 'doc-in-flight-2' }));

    releaseFirst();
    await Promise.all([first, second]);
    expect(events).toEqual(['rpc:doc-in-flight-1', 'rpc:doc-in-flight-2']);
  });

  it('coalesces five pushes of the same id into one atomic push (last-write-wins)', async () => {
    const names: string[] = [];
    supabaseMock.rpc.mockImplementation(async (name: string, params: { p_document?: { name: string } }) => {
      if (name === 'canvas_push_document_lww_v2') names.push(params.p_document?.name ?? '');
      return { data: true, error: null };
    });

    for (let i = 0; i < 5; i++) {
      queueCanvasCloudPush(makeDoc({ id: 'doc-same', name: `v${i}`, updatedAt: '2026-07-22T12:00:00Z' }));
    }

    await vi.waitFor(() => {
      expect(names).toEqual(['v4']);
    });
    expect(supabaseMock.rpc).toHaveBeenCalledTimes(1);
  });

  it('runs push immediately when opChain is idle', async () => {
    await expect(queueCanvasCloudPush(makeDoc({ id: 'doc-idle' }))).resolves.toBeUndefined();
    expect(supabaseMock.rpc).toHaveBeenCalledWith(
      'canvas_push_document_lww_v2',
      expect.objectContaining({ p_document: expect.objectContaining({ id: 'doc-idle' }) }),
    );
  });

  it('keeps a queued push durable until the server accepts it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    supabaseMock.rpc.mockImplementation(async () => {
      await gate;
      return { data: true, error: null };
    });
    const push = queueCanvasCloudPush(makeDoc({ id: 'doc-durable' }));
    try {
      await vi.waitFor(() => expect(supabaseMock.rpc).toHaveBeenCalled());
      expect(pendingCanvasPushes()).toEqual([{ id: 'doc-durable' }]);
    } finally {
      release();
      await push;
    }
    expect(pendingCanvasPushes()).toEqual([]);
  });

  it('records pending push metadata before loading the cloud module', async () => {
    const doc = makeDoc({ id: 'doc-before-import' });
    const push = queuePushBeforeImport(doc);
    expect(pendingCanvasPushes()).toEqual([{ id: doc.id }]);
    await push;
    expect(pendingCanvasPushes()).toEqual([]);
  });

  it('recovers a pending push from the latest local document instead of a stored snapshot', async () => {
    const stale = makeDoc({ id: 'doc-recovered', name: 'stale' });
    const latest = makeDoc({ id: stale.id, name: 'latest', updatedAt: '2026-07-22T12:01:00Z' });
    recordPendingCanvasPush({ id: stale.id });
    localStorage.setItem('antares:canvas:pending-pushes', JSON.stringify([{ id: stale.id, doc: stale }]));
    vi.mocked(api.canvasGet).mockResolvedValue({ document: latest });
    await queueCanvasCloudPush(makeDoc({ id: 'doc-next' }));
    expect(api.canvasGet).toHaveBeenCalledWith(latest.id);
    expect(supabaseMock.rpc).toHaveBeenCalledWith(
      'canvas_push_document_lww_v2',
      expect.objectContaining({ p_document: expect.objectContaining({ name: 'latest' }) }),
    );
    expect(pendingCanvasPushes()).toEqual([]);
  });

  it('preserves a newer pending push while the previous version is being accepted', async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
    let calls = 0;
    supabaseMock.rpc.mockImplementation(async () => {
      calls += 1;
      await (calls === 1 ? firstGate : secondGate);
      return { data: true, error: null };
    });
    const doc = makeDoc({ id: 'doc-concurrent' });
    const first = queueCanvasCloudPush(doc);
    let second: Promise<void> | undefined;
    try {
      await vi.waitFor(() => expect(calls).toBe(1));
      second = queueCanvasCloudPush({ ...doc, name: 'latest' }, { forceResurrect: true });
      releaseFirst();
      await first;
      await vi.waitFor(() => expect(calls).toBe(2));
      expect(pendingCanvasPushes()).toEqual([{ id: doc.id, options: { forceResurrect: true } }]);
    } finally {
      releaseFirst();
      releaseSecond();
      await Promise.all([first, second]);
    }
    expect(pendingCanvasPushes()).toEqual([]);
  });

  it('blocks cloud writes when ownership cannot be checked in the persistent queue', async () => {
    const getItem = Storage.prototype.getItem;
    const storage = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (key) {
      if (key === 'antares:canvas:pending-pushes') throw new Error('Storage unavailable');
      return getItem.call(this, key);
    });
    try {
      await expect(queueCanvasCloudPush(makeDoc())).rejects.toThrow(/cola/);
      expect(supabaseMock.rpc).not.toHaveBeenCalled();
    } finally {
      storage.mockRestore();
    }
  });

  it('discards a pending push when its document is deleted', async () => {
    recordPendingCanvasPush({ id: 'doc-deleted' });
    vi.mocked(api.canvasGet).mockRejectedValue(confirmedAbsence);
    await queueCanvasCloudDelete('doc-deleted');
    expect(pendingCanvasPushes()).toEqual([]);
  });

  it('serializes delete behind a pending push', async () => {
    vi.mocked(api.canvasGet).mockRejectedValue(confirmedAbsence);
    const events: string[] = [];
    let releasePush!: () => void;
    const pushGate = new Promise<void>((resolve) => {
      releasePush = resolve;
    });
    supabaseMock.rpc.mockImplementation(async (name: string) => {
      if (name === 'canvas_push_document_lww_v2') {
        events.push('push');
        await pushGate;
      } else if (name === 'canvas_delete_document_lww_v2') {
        events.push('delete');
      }
      return { data: true, error: null };
    });

    queueCanvasCloudPush(makeDoc({ id: 'doc-1' }));
    await vi.waitFor(() => expect(events).toEqual(['push']));
    queueCanvasCloudDelete('doc-1');

    releasePush();
    await vi.waitFor(() => {
      expect(events).toEqual(['push', 'delete']);
    });
  });

  it('removes a deleted document from the pending retry queue', async () => {
    vi.useFakeTimers();
    const doc = makeDoc({ id: 'doc-deleted-retry' });
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: 'XX001', message: 'temporary failure' },
    });

    try {
      const push = queueCanvasCloudPush(doc);
      const failed = expect(push).rejects.toThrow('temporary failure');
      await vi.advanceTimersByTimeAsync(0);
      await failed;

      vi.mocked(api.canvasGet).mockRejectedValue(confirmedAbsence);
      await queueCanvasCloudDelete(doc.id);
      await vi.advanceTimersByTimeAsync(120_000);

      expect(api.canvasGet).toHaveBeenCalledTimes(1);
      expect(supabaseMock.rpc).toHaveBeenCalledWith(
        'canvas_delete_document_lww_v2',
        expect.objectContaining({ p_id: doc.id }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears unhealthy push status when deleting its last failed retry', async () => {
    vi.useFakeTimers();
    notifyPushHealth(false);
    const doc = makeDoc({ id: 'doc-deleted-health' });
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: 'XX001', message: 'temporary failure' },
    });
    const events: boolean[] = [];
    const unsubscribe = subscribeCanvasPushHealth((unhealthy) => events.push(unhealthy));

    try {
      const push = queueCanvasCloudPush(doc);
      const failed = expect(push).rejects.toThrow('temporary failure');
      await vi.advanceTimersByTimeAsync(0);
      await failed;
      expect(events.at(-1)).toBe(true);

      vi.mocked(api.canvasGet).mockRejectedValue(confirmedAbsence);
      await queueCanvasCloudDelete(doc.id);

      expect(events.at(-1)).toBe(false);
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });

  it('publishes only an accepted queued push', async () => {
    await queueCanvasCloudPush(makeDoc({
      id: 'doc-queued',
      updatedAt: '2026-07-22T12:00:00Z',
    }));

    expect(realtimeMock.broadcastCanvasDocumentSaved).toHaveBeenCalledWith({
      type: 'document_saved',
      documentId: 'doc-queued',
      updatedAt: '2026-07-22T12:00:00Z',
      updatedBy: 'user-1',
    });
  });

  it('reports a queued push rejected by LWW without retrying the stale snapshot', async () => {
    vi.useFakeTimers();
    const events: boolean[] = [];
    const unsubscribe = subscribeCanvasPushHealth((hasError) => events.push(hasError));
    supabaseMock.rpc.mockResolvedValueOnce({ data: false, error: null });
    try {
      await expect(queueCanvasCloudPush(makeDoc({
        id: 'doc-rejected',
        updatedAt: '2026-07-22T12:00:00Z',
      }))).rejects.toThrow('El servidor conservó');
      expect(events.at(-1)).toBe(true);
      expect(pendingCanvasPushes()).toEqual([{ id: 'doc-rejected', waitingForConflict: true }]);
      expect(realtimeMock.broadcastCanvasDocumentSaved).not.toHaveBeenCalled();
      const calls = supabaseMock.rpc.mock.calls.length;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(supabaseMock.rpc).toHaveBeenCalledTimes(calls);
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });

  it('continues the batch and retries a failed queued document', async () => {
    const first = makeDoc({ id: 'doc-batch-fail-1' });
    const second = makeDoc({ id: 'doc-batch-fail-2' });
    let attempts = 0;
    supabaseMock.rpc.mockImplementation(async (name: string) => {
      if (name === 'canvas_push_document_lww_v2') {
        attempts += 1;
        if (attempts === 1) throw new Error('temporary cloud failure');
        return { data: true, error: null };
      }
      return { data: true, error: null };
    });

    const firstPush = queueCanvasCloudPush(first);
    const secondPush = queueCanvasCloudPush(second);

    await expect(firstPush).rejects.toThrow('temporary cloud failure');
    await expect(secondPush).rejects.toThrow('temporary cloud failure');
    await expect(queueCanvasCloudPush(first)).resolves.toBeUndefined();
    expect(supabaseMock.rpc).toHaveBeenCalledWith(
      'canvas_push_document_lww_v2',
      expect.objectContaining({ p_document: second }),
    );
  });

  it('automatically retries a failed queued push with backoff', async () => {
    vi.useFakeTimers();
    const doc = makeDoc({ id: 'doc-auto-retry', updatedAt: '2026-07-22T12:00:00Z' });
    const latest = makeDoc({ id: doc.id, name: 'latest', updatedAt: '2026-07-22T12:01:00Z' });
    vi.mocked(api.canvasGet).mockResolvedValue({ document: latest });
    let calls = 0;
    supabaseMock.rpc.mockImplementation(async (name: string) => {
      if (name === 'canvas_push_document_lww_v2') {
        calls += 1;
        if (calls === 1) return { data: null, error: { code: 'XX001', message: 'temporary failure' } };
        return { data: true, error: null };
      }
      return { data: true, error: null };
    });

    const push = queueCanvasCloudPush(doc);
    const settled = expect(push).rejects.toThrow('temporary failure');
    await vi.advanceTimersByTimeAsync(0);
    await settled;
    expect(calls).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(api.canvasGet).toHaveBeenCalledWith(doc.id);
    expect(supabaseMock.rpc).toHaveBeenLastCalledWith(
      'canvas_push_document_lww_v2',
      expect.objectContaining({ p_document: expect.objectContaining({
        id: latest.id, name: latest.name, updatedAt: latest.updatedAt,
      }) }),
    );
    vi.useRealTimers();
  });

  it('keeps retrying a failed push beyond the old six-attempt cap', async () => {
    vi.useFakeTimers();
    const doc = makeDoc({ id: 'doc-stale-retry', updatedAt: '2026-07-22T12:00:00Z' });
    vi.mocked(api.canvasGet).mockResolvedValue({ document: doc });
    let calls = 0;
    supabaseMock.rpc.mockImplementation(async (name: string) => {
      if (name === 'canvas_push_document_lww_v2') {
        calls += 1;
        return { data: null, error: { code: 'XX001', message: 'still failing' } };
      }
      return { data: true, error: null };
    });

    const push = queueCanvasCloudPush(doc);
    const settled = expect(push).rejects.toThrow('still failing');
    await vi.advanceTimersByTimeAsync(0);
    await settled;
    expect(calls).toBe(1);

    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls).toBeGreaterThan(7);
    vi.useRealTimers();
  });

  it('reports push health transitions to subscribers while retrying', async () => {
    vi.useFakeTimers();
    const doc = makeDoc({ id: 'doc-health', updatedAt: '2026-07-22T12:00:00Z' });
    vi.mocked(api.canvasGet).mockResolvedValue({ document: doc });
    let calls = 0;
    supabaseMock.rpc.mockImplementation(async (name: string) => {
      if (name === 'canvas_push_document_lww_v2') {
        calls += 1;
        if (calls === 1) return { data: null, error: { code: 'XX001', message: 'temporary failure' } };
        return { data: true, error: null };
      }
      return { data: true, error: null };
    });

    const events: boolean[] = [];
    const unsubscribe = subscribeCanvasPushHealth((unhealthy) => events.push(unhealthy));
    try {
      const push = queueCanvasCloudPush(doc);
      const settled = expect(push).rejects.toThrow('temporary failure');
      await vi.advanceTimersByTimeAsync(0);
      await settled;
      expect(events.at(-1)).toBe(true);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls).toBeGreaterThanOrEqual(2);
      expect(events.at(-1)).toBe(false);
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });
});

describe('pushCanvasDocument', () => {
  beforeEach(resetMocks);

  it('uses the atomic LWW RPC for a normal push', async () => {
    const doc = makeDoc({
      id: 'doc-1',
      name: 'Test',
      updatedAt: '2026-07-22T12:00:00Z',
    });

    supabaseMock.rpc.mockResolvedValueOnce({ data: true, error: null });

    const ok = await pushCanvasDocument(doc);

    expect(ok).toBe(true);
    expect(supabaseMock.rpc).toHaveBeenCalledWith('canvas_push_document_lww_v2', {
      p_document: doc,
      p_updated_at: '2026-07-22T12:00:00Z',
      p_force_resurrect: false,
    });
    expect(supabaseMock.chainable.upsert).not.toHaveBeenCalled();
  });

  it('fails closed when remote is newer but version preservation is unavailable', async () => {
    const doc = makeDoc({
      id: 'doc-1',
      updatedAt: '2026-07-22T12:00:00Z',
    });
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'PGRST202', message: 'canvas_push_document_lww_v2 is missing' },
      })
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'PGRST202', message: 'canvas_push_document_lww is missing' },
      });

    await expect(pushCanvasDocument(doc)).rejects.toThrow(/ningún RPC LWW/);
    expect(supabaseMock.chainable.insert).not.toHaveBeenCalled();
    expect(supabaseMock.chainable.upsert).not.toHaveBeenCalled();
  });

  it('aborts before upsert when canvas-asset refs cannot be resolved', async () => {
    const prevApi = window.electronAPI;
    window.electronAPI = {
      ...(prevApi || {}),
      invoke: prevApi?.invoke ?? (async () => ({})),
      canvasAssetGet: vi.fn(async () => {
        throw new Error('not found');
      }),
    } as Window['electronAPI'];

    const doc = makeDoc({
      id: 'doc-1',
      updatedAt: '2026-07-22T13:00:00Z',
      layers: [
        {
          id: 'img1',
          type: 'image',
          name: 'Foto',
          value: 'canvas-asset:missing',
          cssVars: boxCss('0mm', '0mm', '10mm', '10mm'),
        },
      ],
    });

    await expect(pushCanvasDocument(doc)).rejects.toThrow(/No se pudo resolver|canvas-asset/i);
    expect(supabaseMock.chainable.upsert).not.toHaveBeenCalled();

    window.electronAPI = prevApi;
  });

  it('rejects an oversized cloud payload before calling Supabase', async () => {
    const doc = makeDoc({
      id: 'doc-large',
      name: 'x'.repeat(MAX_CLOUD_CANVAS_DOCUMENT_BYTES),
    });

    await expect(pushCanvasDocument(doc)).rejects.toThrow(/16 MiB/);
    expect(supabaseMock.rpc).not.toHaveBeenCalled();
    expect(supabaseMock.chainable.upsert).not.toHaveBeenCalled();
  });

  it('falls back to the legacy atomic LWW RPC when v2 is missing', async () => {
    const doc = makeDoc({ id: 'doc-legacy-rpc', updatedAt: '2026-07-22T12:00:00Z' });
    supabaseMock.rpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: 'PGRST202',
          message: 'Could not find the function public.canvas_push_document_lww_v2',
        },
      })
      .mockResolvedValueOnce({ data: true, error: null });

    await expect(pushCanvasDocument(doc)).resolves.toBe(true);

    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, 'canvas_push_document_lww', {
      p_document: doc,
      p_updated_at: '2026-07-22T12:00:00Z',
    });
    expect(supabaseMock.chainable.upsert).not.toHaveBeenCalled();
  });

  it('forceResurrect without LWW RPCs uses the manual upsert and reports trigger suppression', async () => {
    const doc = makeDoc({ id: 'doc-force', updatedAt: '2026-07-22T12:00:00Z' });
    supabaseMock.rpc.mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: 'rpc missing' },
    });
    enqueue(null);
    enqueue([]);

    await expect(pushCanvasDocument(doc, { forceResurrect: true })).resolves.toBe(false);
    expect(supabaseMock.chainable.upsert).toHaveBeenCalled();
  });

  it('forceResurrect without LWW RPCs accepts a landed manual upsert', async () => {
    const doc = makeDoc({ id: 'doc-force-ok', updatedAt: '2026-07-22T12:00:00Z' });
    supabaseMock.rpc.mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: 'rpc missing' },
    });
    enqueue(null);
    enqueue([{ id: 'doc-force-ok' }]);

    await expect(pushCanvasDocument(doc, { forceResurrect: true })).resolves.toBe(true);
  });

  it('uses the versioned atomic RPC and returns false when remote was newer', async () => {
    const doc = makeDoc({ id: 'doc-1', updatedAt: '2026-07-22T10:00:00Z' });
    supabaseMock.rpc.mockResolvedValueOnce({ data: false, error: null });

    const ok = await pushCanvasDocument(doc);

    expect(ok).toBe(false);
    expect(supabaseMock.rpc).toHaveBeenCalledWith('canvas_push_document_lww_v2', {
      p_document: doc,
      p_updated_at: '2026-07-22T10:00:00Z',
      p_force_resurrect: false,
    });
    expect(supabaseMock.chainable.upsert).not.toHaveBeenCalled();
  });

  it('passes force resurrection through the versioned atomic RPC', async () => {
    const doc = makeDoc({ id: 'doc-1', updatedAt: '2026-07-22T10:00:00Z' });
    supabaseMock.rpc.mockResolvedValueOnce({ data: true, error: null });

    await expect(pushCanvasDocument(doc, { forceResurrect: true })).resolves.toBe(true);

    expect(supabaseMock.rpc).toHaveBeenCalledWith('canvas_push_document_lww_v2', {
      p_document: doc,
      p_updated_at: '2026-07-22T10:00:00Z',
      p_force_resurrect: true,
    });
    expect(supabaseMock.chainable.upsert).not.toHaveBeenCalled();
  });

  it('uses the versioned atomic RPC for remote deletion', async () => {
    supabaseMock.rpc.mockResolvedValueOnce({ data: true, error: null });

    await expect(markRemoteCanvasDeleted('doc-1')).resolves.toBe(true);

    expect(supabaseMock.rpc).toHaveBeenCalledWith('canvas_delete_document_lww_v2', {
      p_id: 'doc-1',
      p_deleted_at: expect.any(String),
    });
    expect(supabaseMock.chainable.update).not.toHaveBeenCalled();
  });

  it('keeps legacy deletion available when the versioned RPC is missing', async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: 'PGRST202',
        message: 'Could not find the function public.canvas_delete_document_lww_v2 in the schema cache',
      },
    });
    enqueue([{ id: 'doc-1' }]);

    await expect(markRemoteCanvasDeleted('doc-1')).resolves.toBe(true);

    expect(supabaseMock.chainable.update).toHaveBeenCalledWith(expect.objectContaining({
      deleted_at: expect.any(String),
      updated_at: expect.any(String),
      updated_by: 'user-1',
    }));
    expect(supabaseMock.chainable.select).toHaveBeenCalledWith('id');
  });

  it('reports false when the legacy tombstone update is suppressed by the LWW trigger', async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: 'PGRST202',
        message: 'Could not find the function public.canvas_delete_document_lww_v2 in the schema cache',
      },
    });
    enqueue([]);

    await expect(markRemoteCanvasDeleted('doc-1')).resolves.toBe(false);
  });

  it('does not hide transient LWW RPC failures behind the legacy upsert', async () => {
    const doc = makeDoc({ id: 'doc-1', updatedAt: '2026-07-22T12:00:00Z' });
    supabaseMock.rpc.mockRejectedValueOnce(new Error('deadlock detected'));

    await expect(pushCanvasDocument(doc)).rejects.toThrow('deadlock detected');
    expect(supabaseMock.chainable.upsert).not.toHaveBeenCalled();
  });

});

describe('pullCanvasDocument', () => {
  beforeEach(resetMocks);

  it('preserves a locally saved edit with a rejected cloud push when the owner edits later', async () => {
    const localDocument = makeDoc({ name: 'Local edit', updatedAt: '2026-07-22T10:00:00Z' });
    const remote = makeDoc({ name: 'Owner edit', updatedAt: '2026-07-22T12:00:00Z' });
    supabaseMock.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Solo el creador puede escribirlo' } });
    await expect(queueCanvasCloudPush(localDocument)).rejects.toThrow('Solo el creador');

    enqueue({ updated_at: remote.updatedAt });
    enqueue({ document: remote, updated_at: remote.updatedAt });
    expect(await pullCanvasDocument(localDocument.id, { localDocument, openDirty: false })).toMatchObject({
      kind: 'conflict', conflict: { localDoc: localDocument, remoteDoc: remote },
    });
    expect(api.canvasSave).not.toHaveBeenCalled();
    expect(pendingCanvasPushes()).toEqual([{ id: localDocument.id }]);
  });

  it('preserves a locally saved edit even when LWW has already rejected that snapshot', async () => {
    const localDocument = makeDoc({ name: 'Local edit', updatedAt: '2026-07-22T10:00:00Z' });
    const remote = makeDoc({ name: 'Owner edit', updatedAt: '2026-07-22T12:00:00Z' });
    supabaseMock.rpc.mockResolvedValueOnce({ data: false, error: null });
    await expect(queueCanvasCloudPush(localDocument)).rejects.toThrow('El servidor conservó');

    enqueue({ updated_at: remote.updatedAt });
    enqueue({ document: remote, updated_at: remote.updatedAt });
    expect(await pullCanvasDocument(localDocument.id, { localDocument, openDirty: false })).toMatchObject({
      kind: 'conflict', conflict: { localDoc: localDocument, remoteDoc: remote },
    });
    expect(api.canvasSave).not.toHaveBeenCalled();
  });

  it('does not persist a pull when the editor became dirty during the fetch', async () => {
    const localDocument = makeDoc({ updatedAt: '2026-07-22T10:00:00Z' });
    const edited = { ...localDocument, name: 'Unsaved edit' };
    const remote = makeDoc({ updatedAt: '2026-07-22T12:00:00Z' });
    let dirty = false;
    enqueue({ updated_at: remote.updatedAt });
    supabaseMock.responses.push(Promise.resolve().then(() => {
      dirty = true;
      return { data: { document: remote, updated_at: remote.updatedAt }, error: null };
    }));
    const result = await pullCanvasDocument(localDocument.id, {
      localDocument, openDirty: false,
      getOpenState: () => ({ document: dirty ? edited : localDocument, dirty }),
    });
    expect(result).toMatchObject({ kind: 'conflict', conflict: { localDoc: { name: 'Unsaved edit' } } });
    expect(api.canvasSave).not.toHaveBeenCalled();
  });

  it('does not report applied when the conditional write finds a concurrent save', async () => {
    const localDocument = makeDoc({ updatedAt: '2026-07-22T10:00:00Z' });
    const remote = makeDoc({ updatedAt: '2026-07-22T12:00:00Z' });
    enqueue({ updated_at: remote.updatedAt });
    enqueue({ document: remote, updated_at: remote.updatedAt });
    vi.mocked(api.canvasSave).mockRejectedValue({ category: 'RESOURCE_LOCKED' });
    await expect(pullCanvasDocument(localDocument.id, { localDocument, openDirty: false }))
      .resolves.toMatchObject({ kind: 'unchanged' });
    expect(api.canvasSave).toHaveBeenCalledWith(expect.any(Object), {
      touch: false, slim: true, expectedUpdatedAt: localDocument.updatedAt,
    });
  });

  it('persists the remote snapshot before returning applied', async () => {
    const localDocument = makeDoc({
      name: 'Local',
      updatedAt: '2026-07-22T10:00:00Z',
    });
    const remoteDocument = makeDoc({
      name: 'Remote',
      updatedAt: '2026-07-22T12:00:00Z',
    });
    vi.mocked(api.canvasSave).mockResolvedValue({ document: remoteDocument });
    enqueue({ updated_at: '2026-07-22T12:00:00Z', deleted_at: null });
    enqueue({ document: remoteDocument, updated_at: '2026-07-22T12:00:00Z' });

    const result = await pullCanvasDocument('doc-1', {
      localDocument,
      openDirty: false,
    });

    expect(result).toMatchObject({ kind: 'applied', remoteUpdatedAt: '2026-07-22T12:00:00Z' });
    expect(vi.mocked(api.canvasSave)).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Remote', updatedAt: '2026-07-22T12:00:00Z' }),
      { touch: false, slim: true, expectedUpdatedAt: localDocument.updatedAt },
    );
  });

  it('returns a conflict without writing when the open document is dirty', async () => {
    const localDocument = makeDoc({ name: 'Local', updatedAt: '2026-07-22T10:00:00Z' });
    const remoteDocument = makeDoc({ name: 'Remote', updatedAt: '2026-07-22T12:00:00Z' });
    enqueue({ updated_at: '2026-07-22T12:00:00Z', deleted_at: null });
    enqueue({ document: remoteDocument, updated_at: '2026-07-22T12:00:00Z' });

    const result = await pullCanvasDocument('doc-1', {
      localDocument,
      openDirty: true,
    });

    expect(result).toMatchObject({
      kind: 'conflict',
      conflict: { localDoc: { name: 'Local' }, remoteDoc: { name: 'Remote' } },
    });
    expect(vi.mocked(api.canvasSave)).not.toHaveBeenCalled();
  });

  it('returns a deletion conflict even when the editor is clean', async () => {
    const localDocument = makeDoc({ updatedAt: '2026-07-22T10:00:00Z' });
    enqueue({
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: '2026-07-22T12:00:00Z',
    });

    const result = await pullCanvasDocument('doc-1', {
      localDocument,
      openDirty: false,
    });

    expect(result).toMatchObject({
      kind: 'deleted',
      conflict: { remoteDoc: null, remoteDeleted: true },
    });
    expect(vi.mocked(api.canvasSave)).not.toHaveBeenCalled();
    expect(supabaseMock.from).toHaveBeenCalledTimes(1);
  });

  it('does not apply an equal or older remote snapshot', async () => {
    const localDocument = makeDoc({ updatedAt: '2026-07-22T12:00:00Z' });
    enqueue({
      updated_at: '2026-07-22T11:00:00Z',
      deleted_at: null,
    });

    const result = await pullCanvasDocument('doc-1', {
      localDocument,
      openDirty: false,
    });

    expect(result).toMatchObject({ kind: 'unchanged', remoteUpdatedAt: '2026-07-22T11:00:00Z' });
    expect(vi.mocked(api.canvasSave)).not.toHaveBeenCalled();
  });

  it('skips the document column fetch when the remote row is not newer', async () => {
    const localDocument = makeDoc({ updatedAt: '2026-07-22T12:00:00Z' });
    enqueue({
      updated_at: '2026-07-22T12:00:00Z',
      deleted_at: null,
    });

    const result = await pullCanvasDocument('doc-1', {
      localDocument,
      openDirty: false,
    });

    expect(result).toMatchObject({ kind: 'unchanged' });
    expect(supabaseMock.from).toHaveBeenCalledTimes(1);
    expect(supabaseMock.chainable.select).toHaveBeenCalledWith('updated_at, deleted_at');
    expect(supabaseMock.chainable.select).not.toHaveBeenCalledWith(
      expect.stringContaining('document'),
    );
  });

  it('fails instead of accepting a remote row without a document snapshot', async () => {
    const localDocument = makeDoc({ updatedAt: '2026-07-22T10:00:00Z' });
    enqueue({ updated_at: '2026-07-22T12:00:00Z', deleted_at: null });
    enqueue({ document: null, updated_at: '2026-07-22T12:00:00Z' });

    await expect(pullCanvasDocument('doc-1', {
      localDocument,
      openDirty: false,
    })).rejects.toThrow(/remote.*document|snapshot/i);
  });

  it('fails instead of accepting a remote row with an invalid timestamp', async () => {
    const localDocument = makeDoc({ updatedAt: '2026-07-22T10:00:00Z' });
    enqueue({
      updated_at: 'not-a-date',
      deleted_at: null,
    });

    await expect(pullCanvasDocument('doc-1', {
      localDocument,
      openDirty: false,
    })).rejects.toThrow(/timestamp|fecha|remote/i);
  });

  it('fails instead of accepting a deletion row with an invalid timestamp', async () => {
    const localDocument = makeDoc({ updatedAt: '2026-07-22T10:00:00Z' });
    enqueue({
      updated_at: 'not-a-date',
      deleted_at: 'not-a-date',
    });

    await expect(pullCanvasDocument('doc-1', {
      localDocument,
      openDirty: false,
    })).rejects.toThrow(/timestamp|fecha|remote/i);
  });
});

