import { useEffect, useState } from 'react';
import { agentApi, type AgentMemoryItem, type AgentProfile, type Consolidation } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { reportFrontendError } from '../../utils/observability';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import MemoryChanges from './MemoryChanges';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const LAST_REVIEW = 'antares:weekly-memory-review';
const PROPOSALS = new Set(['lesson', 'conflict', 'merge', 'archive']);

function summarize(events: Consolidation[], profiles: AgentProfile[], now: number) {
  const ids = new Set(profiles.map((profile) => profile.id));
  let learned = 0;
  let proposed = 0;
  let discarded = 0;
  for (const event of events) {
    if (!ids.has(event.profile_id)) continue;
    if (event.at > now - WEEK && event.at <= now) {
      learned += (event.counts.promoted ?? 0) + (event.counts.updated ?? 0) + (event.counts.superseded ?? 0);
      proposed += event.actions.filter((action) => PROPOSALS.has(action.action)).length;
      discarded += (event.counts.rejected ?? 0) + (event.counts.insufficient ?? 0);
    }
    discarded += event.actions.filter(
      (action) =>
        action.state === 'dismissed' && action.decided_at && action.decided_at > now - WEEK && action.decided_at <= now,
    ).length;
  }
  return `Memoria esta semana · Aprendidos o actualizados ${learned} · Propuestas ${proposed} · Descartados ${discarded}`;
}

export default function WeeklyMemoryReview() {
  const { addToast } = useToast();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AgentMemoryItem[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    let active = true;
    setItems([]);
    setError('');
    void agentApi.agentMemoryList().then(
      (result) => {
        if (active) setItems(result.items);
      },
      (cause) => {
        if (active) setError(errorMessage(cause, 'No se pudieron leer los recuerdos.'));
      },
    );
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    let cancelled = false;
    let running = false;
    const check = async () => {
      if (running) return;
      running = true;
      try {
        const now = Date.now();
        if (now - Number(localStorage.getItem(LAST_REVIEW)) < WEEK) return;
        const { profiles } = await agentApi.agentProfilesList();
        const enabled = profiles.filter((profile) => profile.dreaming && profile.memory_scope !== 'none');
        if (cancelled || !enabled.length) return;
        const { events } = await agentApi.agentMemoryConsolidations();
        if (cancelled || now - Number(localStorage.getItem(LAST_REVIEW)) < WEEK) return;
        localStorage.setItem(LAST_REVIEW, String(now));
        addToast({
          type: 'info',
          message: summarize(events, enabled, now),
          action: { label: 'Ver cambios', onClick: () => setOpen(true) },
          duration: 0,
        });
      } catch (error) {
        reportFrontendError({
          kind: 'api_error',
          message: 'No se pudo leer el resumen semanal de memoria',
          name: error instanceof Error ? error.name : undefined,
        });
      } finally {
        running = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 15 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [addToast]);

  if (!open) return null;
  const close = () => setOpen(false);
  return (
    <DialogSurface
      onClose={close}
      labelledBy="weekly-memory-changes"
      portal
      className="flex max-w-[36rem] flex-col gap-3 p-4"
    >
      <header className="flex shrink-0 items-center justify-between gap-3">
        <h2 id="weekly-memory-changes" className="font-semibold">
          Cambios de memoria
        </h2>
        <Button size="sm" variant="ghost" onClick={close}>
          Cerrar
        </Button>
      </header>
      {error && <p role="alert">{error}</p>}
      <MemoryChanges items={items} close={close} />
    </DialogSurface>
  );
}
