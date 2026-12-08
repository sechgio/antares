import { useEffect } from 'react';
import { agentApi, type AgentRoom } from '../../api/agentApi';

export type TranscriptSnapshot = Awaited<ReturnType<typeof agentApi.agentMessagesList>> & { rooms?: AgentRoom[] };

const LIMIT = 16;
const snapshots = new Map<string, TranscriptSnapshot>();
const inFlight = new Map<string, ReturnType<typeof agentApi.agentMessagesList>>();

// Solo se guarda una conversación en reposo: aprobaciones, preguntas o un turno en curso
// restaurados desde caché parecerían accionables antes de que llegue el estado real.
const isSettled = (res: TranscriptSnapshot) =>
  res.messages.length > 0 && !res.running && !res.pending_approvals.length && !res.questions?.length;

export function cachedTranscript(id: string): TranscriptSnapshot | undefined {
  const hit = snapshots.get(id);
  if (hit) {
    snapshots.delete(id);
    snapshots.set(id, hit);
  }
  return hit;
}

export function storeTranscript(id: string, res: TranscriptSnapshot) {
  const rooms = res.rooms ?? snapshots.get(id)?.rooms;
  snapshots.delete(id);
  if (!isSettled(res)) return;
  snapshots.set(id, { ...res, rooms });
  const oldest = snapshots.keys().next().value;
  if (snapshots.size > LIMIT && oldest !== undefined) snapshots.delete(oldest);
}

export function storeTranscriptRooms(id: string, rooms: AgentRoom[]) {
  const hit = snapshots.get(id);
  if (hit) hit.rooms = rooms;
}

export function forgetTranscript(id: string) {
  snapshots.delete(id);
  inFlight.delete(id);
}

export function clearTranscriptCache() {
  snapshots.clear();
  inFlight.clear();
}

export function useTranscriptCacheOwner(user: { id: string } | null) {
  const userId = user?.id ?? null;
  useEffect(() => clearTranscriptCache, [userId]);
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
  void Promise.resolve()
    .then(() => fetchTranscript(id))
    .then(
      (res) => {
        if (!snapshots.has(id)) storeTranscript(id, res);
      },
      () => {},
    );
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
    plan: res.plan ?? null,
    canResume: res.can_resume === true,
    canResumeSummary: res.can_resume_summary === true,
    tokenBudget: res.token_budget ?? null,
  };
}
