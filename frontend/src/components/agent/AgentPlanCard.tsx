import { useEffect, useState } from 'react';
import { ChevronDown, CircleArrowRight, CircleCheck, CircleDashed, CircleX } from 'lucide-react';
import type { AgentPlan } from '../../api/agentApi';

const STATUS_LABEL: Record<AgentPlan['steps'][number]['status'], string> = {
  pending: 'Pendiente',
  in_progress: 'En curso',
  done: 'Hecho',
  failed: 'Fallido',
};

const STEP_COLOR: Record<AgentPlan['steps'][number]['status'], string> = {
  pending: 'text-[var(--text-muted)]',
  in_progress: 'agent-shimmer',
  done: 'text-[var(--text-muted)]',
  failed: 'text-[var(--text-primary)]',
};

function PlanStepIcon({ status }: { status: AgentPlan['steps'][number]['status'] }) {
  if (status === 'done') return <CircleCheck size={14} className="text-[var(--text-muted)]" aria-hidden="true" />;
  if (status === 'failed') return <CircleX size={14} className="text-[var(--accent-red)]" aria-hidden="true" />;
  if (status === 'in_progress') return <CircleArrowRight size={14} className="text-[var(--text-primary)]" aria-hidden="true" />;
  return <CircleDashed size={14} className="text-[var(--text-muted)] opacity-70" aria-hidden="true" />;
}

function PlanProgress({ done, total }: { done: number; total: number }) {
  if (total > 0 && done === total) return <CircleCheck size={14} className="agent-plan-icon shrink-0 text-[var(--accent-green)]" data-animate aria-hidden="true" />;
  const length = 2 * Math.PI * 5;
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" className="shrink-0 -rotate-90" aria-hidden="true">
      <circle cx="7" cy="7" r="5" fill="none" strokeWidth="1.5" className="stroke-[var(--border-medium)]" />
      <circle cx="7" cy="7" r="5" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeDasharray={length}
        strokeDashoffset={length * (1 - (total ? done / total : 0))} className="agent-plan-progress stroke-[var(--accent-green)]" />
    </svg>
  );
}

export type PlanEvidence = NonNullable<AgentPlan['steps'][number]['evidence_ref']>;

function currentPlanStep(steps: AgentPlan['steps']) {
  return steps.find((step) => step.status === 'in_progress')
    ?? steps.find((step) => step.status === 'failed')
    ?? steps.find((step) => step.status === 'pending')
    ?? steps[steps.length - 1];
}

export function PlanCard({ plan, running, evidenceAction, assignStep, focusedStep }: {
  plan: AgentPlan;
  running: boolean;
  evidenceAction?: (evidence: PlanEvidence) => (() => void) | undefined;
  assignStep?: (step: AgentPlan['steps'][number]) => (() => void) | undefined;
  focusedStep?: { id: string } | null;
}) {
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const done = plan.steps.filter((step) => step.status === 'done').length;
  const failed = plan.steps.filter((step) => step.status === 'failed').length;
  const complete = plan.steps.length > 0 && done === plan.steps.length;
  const paused = !running && !complete;
  const current = currentPlanStep(plan.steps);
  const open = openOverride ?? failed > 0;
  useEffect(() => {
    if (focusedStep) setOpenOverride(true);
  }, [focusedStep]);
  useEffect(() => {
    if (!focusedStep || !open) return;
    const row = document.getElementById(`agent-plan-step-${focusedStep.id}`);
    row?.scrollIntoView?.({ block: 'nearest' });
    row?.focus({ preventScroll: true });
  }, [focusedStep, open]);
  const headline = complete ? plan.goal : current?.title || plan.goal;
  return (
    <section aria-label="Plan del agente" className="agent-trace-in w-full rounded-xl bg-[color:color-mix(in_srgb,var(--text-primary)_4%,transparent)] text-base leading-relaxed">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpenOverride(!open)}
        className="group flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        <PlanProgress done={done} total={plan.steps.length} />
        <span className="shrink-0 font-medium text-[var(--text-primary)]">{complete ? 'Plan completado' : paused ? 'Plan en pausa' : 'Plan'}</span>
        <span className={`min-w-0 flex-1 truncate text-[var(--text-muted)] ${current?.status === 'in_progress' && running && !complete ? 'agent-shimmer' : ''}`} title={headline}>{headline}</span>
        {failed > 0 && <span className="shrink-0 text-sm text-[var(--accent-red)]">{failed} fallido{failed === 1 ? '' : 's'}</span>}
        <span className="shrink-0 tabular-nums text-sm text-[var(--text-muted)]" aria-label={`${done} de ${plan.steps.length} hechos${failed ? `, ${failed} fallidos` : ''}`}>{done}/{plan.steps.length}</span>
        <ChevronDown size={14} className={`shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${open ? '' : '-rotate-90'}`} aria-hidden="true" />
      </button>
      <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
        <div className="agent-subagent-body overflow-hidden" inert={!open} aria-hidden={!open}>
          <p className="truncate px-3 pb-1 text-xs leading-normal text-[var(--text-muted)]" title={plan.goal}>{plan.goal}</p>
          <ol className="space-y-1 px-3 pb-2.5">
            {plan.steps.map((step, index) => {
              const openEvidence = step.evidence_ref && evidenceAction?.(step.evidence_ref);
              const assign = assignStep?.(step);
              const status = paused && step.status === 'in_progress' ? 'pending' : step.status;
              return (
                <li key={step.id ?? `${index}-${step.title}`} id={step.id ? `agent-plan-step-${step.id}` : undefined}
                  tabIndex={step.id ? -1 : undefined} className="flex items-start gap-2">
                  <span key={status} data-animate={running || undefined} className="agent-plan-icon flex h-5 shrink-0 items-center"><PlanStepIcon status={status} /></span>
                  <span className="min-w-0">
                    <span className="sr-only">{STATUS_LABEL[status]}. </span>
                    <span data-done={status === 'done' || undefined} className={`agent-plan-title ${STEP_COLOR[status]}`}>{step.title}</span>
                    {step.evidence && <span className="line-clamp-2 block break-words text-xs leading-normal text-[var(--text-muted)]" title={step.evidence}>{step.evidence}</span>}
                    {openEvidence && (
                      <button type="button" aria-label={`Abrir evidencia de ${step.title}`} onClick={openEvidence}
                        className="agent-plan-evidence mt-0.5 block text-xs leading-normal text-[var(--text-secondary)] underline decoration-[var(--border-medium)] underline-offset-2 transition-colors hover:text-[var(--text-primary)] hover:decoration-current">
                        Abrir evidencia
                      </button>
                    )}
                    {assign && (
                      <button type="button" aria-label={`Asignar ${step.title} a un Bot`} onClick={assign}
                        className="mt-0.5 block text-xs text-[var(--text-secondary)] underline decoration-[var(--border-medium)] underline-offset-2">
                        Asignar a un Bot
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}
