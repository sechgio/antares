import { expect, it } from 'vitest';
import { PROGRESS_LIMIT, mergeAgentProgress, parseAgentProgress, progressName, type AgentProgressItem } from './AgentProgress';

function item(id: string, event: AgentProgressItem['event'], status = 'running'): AgentProgressItem {
  return {
    key: `subagent:${id}`, source: 'subagent', id, name: id, event, status, detail: '', output: '',
    cancellable: event === 'start' || event === 'step',
  };
}

it('interpreta solo el progreso de la sesión activa', () => {
  expect(parseAgentProgress('s1', {
    session_id: 's2', source: 'subagent', event: 'start', id: 'c1', name: 'Investigador', cancellable: true,
  })).toBeNull();
  const parsed = parseAgentProgress('s1', {
    session_id: 's1', source: 'shell_job', event: 'step', id: 'j1', name: 'build',
    status: 'running', stdout: 'Compilando…', cancellable: true,
  });
  expect(parsed).toMatchObject({ key: 'shell_job:j1', source: 'shell_job', output: 'Compilando…' });
});

it('una actualización repetida o atrasada no mueve ni sustituye el progreso nuevo', () => {
  const active = [item('a', 'start'), item('b', 'start')];
  const event = { session_id: 's', source: 'subagent', id: 'a', event: 'step', seq: 4, detail: 'Cuatro' };
  const current = mergeAgentProgress(active, parseAgentProgress('s', event)!);
  expect(current.map(entry => entry.id)).toEqual(['a', 'b']);
  expect(current[0].detail).toBe('Cuatro');
  for (const seq of [3, 4]) {
    expect(mergeAgentProgress(current, parseAgentProgress('s', { ...event, seq, detail: 'Otro' })!)).toBe(current);
  }
});

it('conserva las filas activas al superar el límite', () => {
  let items: AgentProgressItem[] = [];
  for (let index = 0; index < PROGRESS_LIMIT + 2; index += 1) {
    items = mergeAgentProgress(items, item(String(index), 'start'));
  }
  expect(items).toHaveLength(PROGRESS_LIMIT + 2);
  for (let index = 0; index < PROGRESS_LIMIT; index += 1) {
    items = mergeAgentProgress(items, item(String(index), 'finish', 'done'));
  }
  expect(items.filter((entry) => entry.event === 'start')).toHaveLength(2);
  expect(items).toHaveLength(PROGRESS_LIMIT);
});

it('conserva la salida final separada y el código aunque lleguen pasos atrasados', () => {
  const base = { session_id: 's', source: 'shell_job', id: 'j' };
  const partial = parseAgentProgress('s', { ...base, event: 'step', stdout: 'parcial' })!;
  const terminal = parseAgentProgress('s', { ...base, event: 'error', status: 'failed', stdout: 'final\n', stderr: 'aviso', exit_code: 2 })!;
  const completed = mergeAgentProgress([partial], terminal);
  expect(mergeAgentProgress(completed, partial)).toBe(completed);
  expect(completed[0]).toMatchObject({ stdout: 'final\n', stderr: 'aviso', exitCode: 2, cancellable: false });
});

it('respeta el contrato de cancelación sin perder el nombre del job', () => {
  const start = parseAgentProgress('s1', {
    session_id: 's1', source: 'shell_job', event: 'start', id: 'j1', name: 'npm run build', cancellable: true,
  });
  const step = parseAgentProgress('s1', {
    session_id: 's1', source: 'shell_job', event: 'step', id: 'j1', status: 'running', cancellable: false,
  });
  expect(step?.cancellable).toBe(false);
  const [merged] = mergeAgentProgress([start!], step!);
  expect(progressName(merged)).toBe('npm run build');
  const unnamed = parseAgentProgress('s1', { session_id: 's1', source: 'subagent', event: 'start', id: 'c1' });
  expect(progressName(unnamed!)).toBe('Subagente');
});
