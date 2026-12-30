import { useLayoutEffect } from 'react';
import { agentApi, type AgentRoom } from '../../api/agentApi';

export type TranscriptSnapshot = Awaited<ReturnType<typeof agentApi.agentMessagesList>> & { rooms?: AgentRoom[] };

const LIMIT = 16;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const MAX_PREFETCHES = 2;
const snapshots = new Map<string, { snapshot: TranscriptSnapshot; bytes: number }>();
const inFlight = new Map<string, ReturnType<typeof agentApi.agentMessagesList>>();
const pendingReads = new Set<{ id: string }>();

export function beginTranscriptRead(id: string) {
  const read = { id };
  pendingReads.add(read);
  return {
    isCurrent: () => pendingReads.has(read),
    finish: () => pendingReads.delete(read),
  };
}

const isSettled = (res: TranscriptSnapshot) =>
  res.messages.length > 0 && !res.running && !res.pending_approvals.length && !res.questions?.length;

export function cachedTranscript(id: string): TranscriptSnapshot | undefined {
  const hit = snapshots.get(id);
  if (hit) {
    snapshots.delete(id);
    snapshots.set(id, hit);
  }
  return hit?.snapshot;
}

function estimateBytes(value: unknown, depth = 0): number {
  if (typeof value === 'string') return value.length * 2;
  if (!value || typeof value !== 'object') return 8;
  if (depth >= 32) return MAX_CACHE_BYTES + 1;
  let bytes = 32;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    bytes += 16 + key.length * 2 + estimateBytes(Reflect.get(value, key), depth + 1);
    if (bytes > MAX_CACHE_BYTES) break;
  }
  return bytes;
}

function trimCache() {
  let total = 0;
  for (const entry of snapshots.values()) total += entry.bytes;
  for (const [id, entry] of snapshots) {
    if (total <= MAX_CACHE_BYTES && snapshots.size <= LIMIT) break;
    snapshots.delete(id);
    total -= entry.bytes;
  }
}

export function storeTranscript(id: string, res: TranscriptSnapshot) {
  const rooms = res.rooms ?? snapshots.get(id)?.snapshot.rooms;
  snapshots.delete(id);
  if (!isSettled(res)) return;
  const snapshot = { ...res, rooms };
  const bytes = estimateBytes(snapshot);
  if (bytes > MAX_CACHE_BYTES) return;
  snapshots.set(id, { snapshot, bytes });
  trimCache();
}

export function storeTranscriptRooms(id: string, rooms: AgentRoom[]) {
  const hit = snapshots.get(id);
  if (hit) storeTranscript(id, { ...hit.snapshot, rooms });
}

export function forgetTranscript(id: string) {
  snapshots.delete(id);
  inFlight.delete(id);
  for (const read of pendingReads) {
    if (read.id === id) pendingReads.delete(read);
  }
}

export function clearTranscriptCache() {
  snapshots.clear();
  inFlight.clear();
  pendingReads.clear();
}

export function useTranscriptCacheOwner(user: { id: string } | null) {
  const userId = user?.id ?? null;
  useLayoutEffect(() => clearTranscriptCache, [userId]);
}

export function fetchTranscript(id: string): ReturnType<typeof agentApi.agentMessagesList> {
  const running = inFlight.get(id);
  if (running) return running;
  const request = agentApi.agentMessagesList(id);
  inFlight.set(id, request);
  const settle = () => {
    if (inFlight.get(id) === request) inFlight.delete(id);
  };
  request.then(settle, settle);
  return request;
}

export function prefetchTranscript(id: string) {
  if (!id || snapshots.has(id) || inFlight.has(id)) return;
  const read = beginTranscriptRead(id);
  void Promise.resolve()
    .then(() => (read.isCurrent() && inFlight.size < MAX_PREFETCHES ? fetchTranscript(id) : undefined))
    .then(
      (res) => {
        if (res && read.isCurrent() && !snapshots.has(id)) storeTranscript(id, res);
      },
      () => console.warn('Falló la precarga de la conversación.'),
    )
    .finally(read.finish);
}

export function loadTranscriptRooms(id: string, onRooms: (rooms: AgentRoom[]) => void) {
  const read = beginTranscriptRead(id);
  void agentApi
    .agentRoomsList(id)
    .then((list) => {
      if (!read.isCurrent()) return;
      const rooms = list.rooms ?? [];
      storeTranscriptRooms(id, rooms);
      onRooms(rooms);
    })
    .catch(() => console.warn('Falló la precarga del historial.'))
    .finally(read.finish);
}

export function transcriptDetails(res: TranscriptSnapshot) {
  return {
    artifacts: res.artifacts ?? [],
    questions: res.questions ?? [],
    panels: res.panels ?? [],
    delegations: res.delegations ?? [],
    handoffs: res.handoffs ?? [],
    context: res.context ?? null,
    usage: res.usage ?? null,
    contextWindow: res.context_window ?? null,
    compactionThresholds: res.compaction_thresholds ?? null,
    compacting: !!res.compacting,
    canResume: res.can_resume === true,
    canResumeSummary: res.can_resume_summary === true,
    tokenBudget: res.token_budget ?? null,
  };
}

export function shouldLoadMessages(optimisticCount: number, changing: boolean, missing: boolean, stale: boolean) {
  return !optimisticCount && (changing || (missing && !stale));
}
