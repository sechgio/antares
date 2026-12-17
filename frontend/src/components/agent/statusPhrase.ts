const THINKING_PHRASES = ['Pensándolo bien', 'Dándole vueltas', 'Juntando las piezas'] as const;
const WORKING_PHRASES = [
  'Sacándolo adelante',
  'Avanzando',
  'Trabajando en ello',
  'Encargándose',
  'Avanzando poco a poco',
] as const;

export function heldPhrase(bank: readonly string[], seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (Math.imul(hash, 33) + seed.charCodeAt(i)) >>> 0;
  return bank[hash % bank.length];
}

export function phraseCycle(text: string): readonly string[] | null {
  if ((WORKING_PHRASES as readonly string[]).includes(text)) return WORKING_PHRASES;
  if ((THINKING_PHRASES as readonly string[]).includes(text)) return THINKING_PHRASES;
  return null;
}

export function thinkingPhrase(seed: string): string {
  return heldPhrase(THINKING_PHRASES, seed);
}

export function workingPhrase(seed: string): string {
  return heldPhrase(WORKING_PHRASES, seed);
}

export function toolStatus(name: string): string | null {
  if (name === 'shell_output') return 'Esperando resultados';
  if (name === 'shell_run' || name.startsWith('shell_job')) return 'Ejecutando algunos comandos';
  if (name === 'fs_search' || name === 'sessions_search') return 'Investigando';
  if (name === 'fs_read' || name === 'fs_list' || name === 'skills_read' || name === 'skills_list')
    return 'Leyendo el archivo';
  if (name === 'fs_write' || name === 'fs_edit' || name === 'skill_create') return 'Tomando nota';
  if (name === 'web_read' || name === 'web_text' || name === 'web_screenshot') return 'Leyendo un poco';
  if (name.startsWith('web_')) return 'Navegando por páginas';
  if (
    name.startsWith('cua_') ||
    name === 'desktop_click' ||
    name === 'desktop_type' ||
    name === 'desktop_key' ||
    name === 'desktop_scroll'
  )
    return 'Haciendo clics';
  if (name.startsWith('desktop_')) return 'Trabajando en tu computadora';
  if (name === 'agent_message') return 'Enviando un mensaje';
  if (name === 'subagent_run' || name.startsWith('agent_')) return 'Consultando con otro agente';
  if (name === 'ask_user') return 'Necesita tu respuesta';
  return null;
}

export function planStepText(calls: { name: string; status: string; params?: Record<string, unknown> }[]): string | null {
  const plan = [...calls].reverse().find((call) => call.name === 'task_plan' && !['denied', 'failed', 'interrupted'].includes(call.status));
  const steps = plan?.params?.steps;
  if (!Array.isArray(steps)) return null;
  for (const step of steps) {
    if (step?.status === 'in_progress' && typeof step.title === 'string' && step.title.trim()) return step.title.replace(/\s+/g, ' ').trim();
  }
  return null;
}

const MAX_STATUS_CHARS = 60;
const SETTLED_FAILURES = ['denied', 'failed', 'interrupted'];

export function modelStatus(calls: { name: string; status: string; params?: Record<string, unknown> }[]): string | null {
  const call = [...calls]
    .reverse()
    .find((item) => ['status_set', 'task_plan'].includes(item.name) && !SETTLED_FAILURES.includes(item.status));
  const raw = call?.name === 'status_set' ? call.params?.status : null;
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/\s+/g, ' ').replace(/^est[aá]\s+/i, '').replace(/^[\s."'«»]+|[\s."'«»]+$/g, '').slice(0, MAX_STATUS_CHARS).trimEnd();
  return text ? text.charAt(0).toLocaleUpperCase('es') + text.slice(1) : null;
}

function awaitsSomeone(label: string): boolean {
  return label === 'Necesita tu respuesta' || label === 'Esperando un evento' || [...WAIT_LABELS.values()].includes(label);
}

export function liveStatus(toolLabel: string, planStep: string | null, status: string | null = null): string {
  if (status && !awaitsSomeone(toolLabel)) return status;
  return planStep && phraseCycle(toolLabel) ? planStep : toolLabel;
}

const FILE_VERBS: Record<string, string> = { fs_read: 'Leyendo', fs_write: 'Escribiendo', fs_edit: 'Editando' };
const WAIT_LABELS: ReadonlyMap<unknown, string> = new Map([
  ['time', 'Esperando para continuar'],
  ['file', 'Esperando un archivo'],
  ['autoimg_operation', 'Esperando a AutoIMG'],
  ['delegation', 'Esperando a otro Bot'],
  ['shell_job', 'Esperando el resultado del comando'],
  ['gmail_new', 'Esperando un correo'],
  ['outlook_new', 'Esperando un correo'],
  ['github_run', 'Esperando a GitHub Actions'],
  ['http', 'Esperando respuesta del sitio'],
]);

function compactToolStatus(tool: string): string {
  if (tool === 'fs_search' || tool === 'fs_list') return 'Buscando el archivo';
  if (tool === 'fs_read') return 'Leyendo el archivo';
  if (tool === 'fs_write' || tool === 'fs_edit') return 'Actualizando el archivo';
  if (tool.startsWith('web_')) return 'Consultando información';
  return toolStatus(tool) ?? 'Trabajando en ello';
}

const AGENT_CALLS = new Set(['agent_delegate', 'agent_message', 'agent_check', 'agent_transcript', 'subagent_run']);

function agentActivity(tool: string, agent: unknown, agentName?: (agent: string) => string | undefined) {
  const name = AGENT_CALLS.has(tool) && typeof agent === 'string' ? agentName?.(agent) : undefined;
  if (!name) return null;
  return tool === 'agent_message' ? `Escribiendo a ${name}` : `Consultando a ${name}`;
}

export function activityText(
  call?: { name: string; params?: Record<string, unknown> },
  compact = false,
  agentName?: (agent: string) => string | undefined,
): string {
  const tool = call?.name;
  if (!tool) return 'Trabajando en ello';
  if (tool === 'wait_event') return WAIT_LABELS.get(call.params?.kind) ?? 'Esperando un evento';
  const named = agentActivity(tool, call.params?.agent, agentName);
  if (named) return named;
  if (compact) return compactToolStatus(tool);
  const path = call.params?.path;
  const file = typeof path === 'string' ? path.split(/[\\/]/).pop() : '';
  if (FILE_VERBS[tool] && file) return `${FILE_VERBS[tool]} ${file}`;
  return toolStatus(tool) ?? 'Trabajando en ello';
}
