import { createContext } from 'react';
import { detectedLanguage, languageFor } from '../../../../shared/response-language.js';
import type { AgentMessage, AgentToolCall } from '../../api/agentApi';

const THINKING_PHRASES = ['Pensándolo bien', 'Dándole vueltas', 'Juntando las piezas'] as const;
const WORKING_PHRASES = [
  'Sacándolo adelante',
  'Avanzando',
  'Trabajando en ello',
  'Encargándose',
  'Avanzando poco a poco',
] as const;

export const ConversationLanguage = createContext('es');

export function conversationLanguage(messages: AgentMessage[]) {
  return messages.reduce((previous, message) => {
    if (message.role === 'user') return languageFor(message.content, previous);
    return message.response_language ?? previous;
  }, 'es');
}

const progressPairs = [
  ['Leyendo el archivo', 'Reading the file'], ['Preparando el correo', 'Preparing the email'],
  ['Esperando resultados', 'Waiting for results'], ['Preparando el documento', 'Preparing the document'],
  ['Consultando con otro agente', 'Checking with another agent'], ['Necesita tu respuesta', 'Waiting for your reply'],
  ['Enviando tu mensaje', 'Sending your message'], ['Pensando…', 'Thinking…'], ['Pensó', 'Thought'],
  ['Reflexionó', 'Reviewed'], ['Leyendo la hoja de Google', 'Reading the spreadsheet'],
  ['Ejecutando algunos comandos', 'Running commands'], ['Investigando', 'Researching'],
  ['Trabajando en tu computadora', 'Working on your computer'], ['Navegando por páginas', 'Browsing the web'],
  ['Preparando el libro de Excel', 'Planning Excel workbook creation'], ['Actualizando la hoja de Google', 'Updating the spreadsheet'],
  ['Buscando en Gmail', 'Searching Gmail'], ['Buscando en Outlook', 'Searching Outlook'],
  ['Haciendo clics', 'Interacting with the desktop'], ['Leyendo un poco', 'Reading'], ['Tomando nota', 'Writing'],
];
const working: Record<string, string> = { es: 'Trabajando en ello', en: 'Working on it', fr: 'En cours', pt: 'Em andamento',
  it: 'In corso', de: 'In Bearbeitung', zh: '处理中', ja: '作業中', ru: 'В работе', ar: 'جارٍ العمل', ko: '작업 중' };

export function progressText(text: string, language: string) {
  if (/^(?:Paso \d+ de \d+|Step \d+ of \d+) · /.test(text)) return text;
  const pair = progressPairs.find(items => items.includes(text));
  if (pair) return language === 'en' ? pair[1] : language === 'es' ? pair[0] : working[language] ?? text;
  const cycle = phraseCycle(text);
  if (cycle && language === 'en') return cycle === THINKING_PHRASES ? 'Thinking…' : working.en;
  const found = detectedLanguage(text);
  if (found === language || (!found && language === 'es')) return text;
  return working[language] ?? text;
}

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

const SERVICE_STATUS = new Map([
  ['gmail_search', 'Buscando en Gmail'],
  ['outlook_search', 'Buscando en Outlook'],
  ['outlook_get', 'Leyendo el correo en Outlook'],
  ['mail_draft', 'Preparando el correo'],
  ['mail_send', 'Enviando el correo'],
  ['gsheets_read', 'Leyendo la hoja de Google'],
  ['gsheets_update_range', 'Actualizando la hoja de Google'],
  ['gsheets_append', 'Añadiendo filas a la hoja de Google'],
  ['document_prepare', 'Revisando los datos del documento'],
  ['document_generate', 'Preparando el documento'],
  ['page_create', 'Creando la página'],
  ['living_ui_render', 'Preparando la tarjeta interactiva'],
]);

const READ_TOOLS = new Set(['fs_read', 'file_read', 'fs_list', 'skills_read', 'skills_list']);

export function toolStatus(name: string): string | null {
  if (name === 'shell_output') return 'Esperando resultados';
  if (name === 'shell_run' || name.startsWith('shell_job')) return 'Ejecutando algunos comandos';
  if (name === 'fs_search' || name === 'sessions_search') return 'Investigando';
  if (READ_TOOLS.has(name)) return 'Leyendo el archivo';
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
  return SERVICE_STATUS.get(name) ?? null;
}

const MAX_STATUS_CHARS = 60;
const SETTLED_FAILURES = ['denied', 'failed', 'interrupted'];
const WEB_PROGRESS = ['consulta web', 'consultas web'] as const;
const PROGRESS_TOOLS = new Map<string, readonly [string, string]>([
  ['fs_read', ['lectura', 'lecturas']],
  ['fs_list', ['listado', 'listados']],
  ['fs_search', ['búsqueda', 'búsquedas']],
  ['fs_write', ['escritura', 'escrituras']],
  ['fs_edit', ['edición', 'ediciones']],
  ['web_read', WEB_PROGRESS],
  ['web_text', WEB_PROGRESS],
]);
const PROGRESS_BATCH_SIZE = 3;

export function joinActivityLabels(labels: string[]): string {
  return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} y ${labels[labels.length - 1]}` : labels[0];
}

function compactProgress(messages: AgentMessage[], start: number): string | null {
  const completed = new Map<readonly [string, string], number>();
  let total = 0;
  for (let index = messages.length - 1; index >= start; index -= 1) {
    const message = messages[index];
    if (!message.notice && message.content?.trim()) break;
    for (const call of message.tool_calls ?? []) {
      const labels = PROGRESS_TOOLS.get(call.name);
      if (!labels || call.status !== 'done') continue;
      completed.set(labels, (completed.get(labels) ?? 0) + 1);
      total += 1;
    }
  }
  if (total < PROGRESS_BATCH_SIZE) return null;
  return `Completó ${joinActivityLabels([...completed].map(([terms, quantity]) => `${quantity} ${terms[quantity === 1 ? 0 : 1]}`))}`;
}

export type VisibleStep = { title: string; status: string; evidence?: string };
type VisiblePlan = { goal?: string; constraints?: string[]; done_when?: string; steps: VisibleStep[] };

export function latestPlan(calls: AgentToolCall[]): VisiblePlan {
  for (const call of [...calls].reverse()) {
    if (!['task_plan', 'script_run'].includes(call.name) || SETTLED_FAILURES.includes(call.status)) continue;
    let plan = call.params;
    if (call.result) {
      try { plan = JSON.parse(call.result)?.plan ?? plan; }
      catch { if (!plan.steps) continue; }
    }
    const { steps, goal, constraints, done_when } = plan;
    if (!Array.isArray(steps) || !steps.every(step => typeof step?.title === 'string')) continue;
    return {
      goal: typeof goal === 'string' ? goal : undefined,
      constraints: Array.isArray(constraints) ? constraints.filter(c => typeof c === 'string') : undefined,
      done_when: typeof done_when === 'string' ? done_when : undefined,
      steps,
    };
  }
  return { steps: [] };
}

export function latestSteps(calls: AgentToolCall[]): VisibleStep[] {
  return latestPlan(calls).steps;
}

export function currentStep(calls: AgentToolCall[], language = 'es') {
  const steps = latestSteps(calls);
  let index = steps.findIndex(step => step.status === 'in_progress');
  if (index < 0) index = steps.findIndex(step => step.status === 'pending');
  if (index < 0) return null;
  const prefix = language === 'en' ? `Step ${index + 1} of ${steps.length}` : `Paso ${index + 1} de ${steps.length}`;
  return prefix + ' · ' + steps[index].title;
}

export function conversationWorkLabel(messages: AgentMessage[], start: number, calls: AgentToolCall[],
  active: AgentToolCall | undefined, compact: boolean): string {
  const step = currentStep(calls, conversationLanguage(messages));
  if (step) return step;
  const status = turnStatus(messages, calls);
  if (compact && !active && !status) return compactProgress(messages, start) ?? 'Trabajando en ello';
  return liveStatus(activityText(active, compact), status);
}

const FILE_RESEARCH = new Set(['fs_list', 'fs_search', 'fs_read', 'file_read']);

function activityKind(call: AgentToolCall): string {
  return FILE_RESEARCH.has(call.name) ? 'file-research' : call.name;
}

export function turnStatus(messages: AgentMessage[], calls: AgentToolCall[]): string | null {
  if (!calls.some(call => call.name === 'status_set')) return null;
  let activity: string | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') break;
    const batch = messages[i].tool_calls;
    if (!batch?.length) continue;
    const work = batch.filter(call => !['task_reflect', 'task_plan', 'status_set', 'task_report'].includes(call.name)
      && (call.status === 'running' || call.status === 'done'));
    if (activity && work.length && !work.some(call => activityKind(call) === activity)) return null;
    const status = modelStatus(batch.filter(call => call.name === 'status_set'));
    if (status) return status;
    if (batch.some(call => call.name === 'task_plan' && !SETTLED_FAILURES.includes(call.status))) return null;
    if (!activity && work.length) activity = activityKind(work[0]);
  }
  return null;
}

export function modelStatus(calls: { name: string; status: string; params?: Record<string, unknown> }[]): string | null {
  const call = [...calls].reverse()
    .find(item => ['status_set', 'task_plan'].includes(item.name) && !SETTLED_FAILURES.includes(item.status));
  const raw = call?.name === 'status_set' ? call.params?.status : null;
  return typeof raw === 'string' ? statusText(raw) : null;
}

function statusText(raw: string): string | null {
  const text = raw.replace(/\s+/g, ' ').replace(/^[\s."'«»]+|[\s."'«»]+$/g, '').replace(/^(?:est[aá]|is)\s+/i, '');
  if (!text) return null;
  const label = text.charAt(0).toLocaleUpperCase('es') + text.slice(1);
  if (label.length <= MAX_STATUS_CHARS) return label;
  const segments = new Intl.Segmenter('es').segment(label);
  const end = segments.containing(MAX_STATUS_CHARS - 1)?.index ?? MAX_STATUS_CHARS - 1;
  return label.slice(0, end).trimEnd() + '…';
}

export function awaitsSomeone(label: string): boolean {
  return label === 'Necesita tu respuesta' || label === 'Esperando un evento' || [...WAIT_LABELS.values()].includes(label);
}

export function liveStatus(toolLabel: string, status: string | null): string {
  return status && !awaitsSomeone(toolLabel) ? status : toolLabel;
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

function compactToolStatus(tool: string, path: unknown): string {
  if (tool === 'fs_search' || tool === 'fs_list') return 'Buscando el archivo';
  if ((tool === 'fs_read' || tool === 'file_read') && typeof path === 'string') {
    if (/\.pdf$/i.test(path)) return 'Leyendo el PDF';
    if (/\.(xlsx?|xlsm|csv|ods)$/i.test(path)) return 'Leyendo la hoja de cálculo';
    if (/\.(docx?|odt)$/i.test(path)) return 'Leyendo el documento';
    if (/\.(jpe?g|png|webp|bmp|tiff?)$/i.test(path)) return 'Leyendo la imagen';
  }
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

function detailedToolStatus(tool: string, path: unknown): string {
  const file = typeof path === 'string' ? path.split(/[\\/]/).pop() : '';
  if (FILE_VERBS[tool] && file) return `${FILE_VERBS[tool]} ${file}`;
  return toolStatus(tool) ?? 'Trabajando en ello';
}

export function activityText(
  call?: { name: string; params?: Record<string, unknown> },
  compact = false,
  agentName?: (agent: string) => string | undefined,
): string {
  const tool = call?.name;
  if (!tool) return 'Trabajando en ello';
  if (tool === 'wait_event') return WAIT_LABELS.get(call.params?.kind) ?? 'Esperando un evento';
  if (tool === 'file_read' && Array.isArray(call.params?.reconcile)) return 'Comparando las hojas de cálculo';
  if (tool === 'page_create' && call.params?.artifact_id) return 'Actualizando la página';
  const named = agentActivity(tool, call.params?.agent, agentName);
  if (named) return named;
  const path = call.params?.path;
  return compact ? compactToolStatus(tool, path) : detailedToolStatus(tool, path);
}
