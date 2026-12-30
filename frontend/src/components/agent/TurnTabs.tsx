import { useId, useState, type KeyboardEvent } from 'react';
import type { AgentArtifact, AgentMessage } from '../../api/agentApi';
import { latestPlan } from './statusPhrase';
import { fileChange } from './diffLines';
import { FileDiff } from './FileDiff';
import AgentFileCards from './AgentFileCards';
import { ArtifactList } from './ArtifactCard';

export function TurnTabs({
  messages,
  sessionId,
  artifacts,
  refresh,
}: {
  messages: AgentMessage[];
  sessionId: string;
  artifacts: AgentArtifact[];
  refresh: () => void;
}) {
  const [tab, setTab] = useState('Plan');
  const id = useId();
  const names = ['Plan', 'Archivos', 'Cambios'];
  function move(event: KeyboardEvent<HTMLButtonElement>) {
    const current = names.indexOf(tab);
    const target = { ArrowRight: (current + 1) % 3, ArrowLeft: (current + 2) % 3, Home: 0, End: 2 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    setTab(names[target]);
    document.getElementById(id + target)?.focus();
  }
  const index = messages.map((m) => m.role).lastIndexOf('user');
  const turn = messages.slice(Math.max(index, 0));
  const calls = turn.flatMap((m) => m.tool_calls ?? []);
  const { steps, goal, constraints, done_when } = latestPlan(calls);
  const changes = calls.flatMap((call) => {
    const diff = call.status === 'done' && fileChange(call.name, call.params, call.result);
    return diff ? [{ diff, call }] : [];
  });
  const since = turn[0]?.ts ?? 0;
  const results = artifacts.filter(
    (a) => (a.created_at ?? 0) >= since || calls.some((call) => call.result?.includes(a.id)),
  );
  const outputs = calls
    .filter(
      (call) =>
        call.status === 'done' && ['fs_edit', 'fs_write'].includes(call.name) && typeof call.params.path === 'string',
    )
    .map((call) => '`' + call.params.path + '`');
  const text = [...turn.filter((m) => m.role === 'assistant').map((m) => m.content), ...outputs].join('\n');
  return (
    <section
      className="min-w-0 space-y-2 rounded-lg border border-[var(--border-subtle)] p-2 text-sm"
      aria-label="Turno actual"
    >
      <div role="tablist" aria-label="Detalles del turno" className="flex gap-1">
        {names.map((name, i) => (
          <button
            key={name}
            id={id + i}
            role="tab"
            type="button"
            tabIndex={tab === name ? 0 : -1}
            aria-controls={id + 'panel'}
            onKeyDown={move}
            aria-selected={tab === name}
            onClick={() => setTab(name)}
            className="rounded px-2 py-1 aria-selected:bg-[var(--bg-input)]"
          >
            {name}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={id + 'panel'} aria-labelledby={id + names.indexOf(tab)}>
        {tab === 'Plan' &&
          (steps.length ? (
            <div className="space-y-2 break-words">
              {goal && <p className="font-medium">{goal}</p>}
              <ol className="list-decimal space-y-1 pl-5">
                {steps.map((step, i) => (
                  <li key={i} className={step.status === 'in_progress' ? 'font-semibold' : ''}>
                    {step.title}
                    {step.status === 'done' && ' ✓'}
                    {step.status === 'failed' && ' · Pendiente de revisión'}
                    {typeof step.evidence === 'string' && step.evidence && (
                      <p className="text-xs text-[var(--text-secondary)]">{step.evidence}</p>
                    )}
                  </li>
                ))}
              </ol>
              {constraints?.length ? (
                <ul className="list-disc pl-5">
                  {constraints.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              ) : null}
              {done_when && <p>Terminado cuando · {done_when}</p>}
            </div>
          ) : (
            'Sin plan en este turno.'
          ))}
        {tab === 'Archivos' && (
          <>
            <AgentFileCards sessionId={sessionId} text={text} since={since} artifactIds={results.map((a) => a.id)} />
            {results.length > 0 && <ArtifactList sessionId={sessionId} artifacts={results} onRefresh={refresh} />}
            <p className="hidden only:block">Sin archivos en este turno.</p>
          </>
        )}
        {tab === 'Cambios' &&
          (changes.length
            ? changes.map(({ call, diff }) => (
                <div key={call.id}>
                  <p className="truncate">{String(call.params.path ?? '')}</p>
                  <FileDiff change={diff} applied />
                </div>
              ))
            : 'Sin cambios de archivos en este turno.')}
      </div>
    </section>
  );
}
