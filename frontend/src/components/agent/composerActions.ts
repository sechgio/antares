import type { AgentAttachment, AgentContext, AgentMemoryItem, AgentProfile } from '../../api/agentApi';

export type QuickAction = 'files' | 'folder' | 'connections' | 'tasks' | 'library' | 'flows' | 'productivity';
export type ComposerEntry = {
  kind: 'entry';
  group: 'Comandos' | 'Adjuntar o conectar' | 'Archivos y carpetas' | 'Personas';
  label: string;
  detail: string;
  token?: string;
  action?: QuickAction;
};

const commands: ComposerEntry[] = [
  {
    kind: 'entry',
    group: 'Comandos',
    label: '/resumir',
    detail: 'Preparar un resumen de esta conversación',
    token: 'Resume esta conversación y enumera las decisiones pendientes. ',
  },
  {
    kind: 'entry',
    group: 'Comandos',
    label: '/rutina',
    detail: 'Programar un encargo recurrente',
    token: 'Programa una rutina para ',
  },
  { kind: 'entry', group: 'Comandos', label: '/tareas', detail: 'Ver el estado de todas las tareas', action: 'tasks' },
  {
    kind: 'entry',
    group: 'Comandos',
    label: '/entregables',
    detail: 'Buscar archivos y borradores por sesión',
    action: 'library',
  },
  { kind: 'entry', group: 'Comandos', label: '/flujos', detail: 'Importar o exportar un flujo', action: 'flows' },
  {
    kind: 'entry',
    group: 'Comandos',
    label: '/productividad',
    detail: 'Revisar costos y configurar el tope',
    action: 'productivity',
  },
];
const attach: ComposerEntry[] = [
  {
    kind: 'entry',
    group: 'Adjuntar o conectar',
    label: 'Adjuntar archivos',
    detail: 'Elegir documentos del equipo',
    action: 'files',
  },
  {
    kind: 'entry',
    group: 'Adjuntar o conectar',
    label: 'Adjuntar carpeta',
    detail: 'Elegir una carpeta del equipo',
    action: 'folder',
  },
  {
    kind: 'entry',
    group: 'Adjuntar o conectar',
    label: 'Conectar un servicio',
    detail: 'Configurar cuentas y servidores MCP',
    action: 'connections',
  },
];

export function actions(mode: '/' | '+', query: string) {
  const choices = mode === '/' ? commands : attach;
  return choices.filter((item) => item.label.toLowerCase().replace(/^\//, '').startsWith(query.toLowerCase()));
}

export function references(
  context: AgentContext | undefined,
  attachments: AgentAttachment[],
  people: AgentMemoryItem[],
  profile: AgentProfile | null | undefined,
  query: string,
) {
  const options: ComposerEntry[] = [];
  const files = new Map((context?.files ?? []).map((item) => [item.path, item.folder]));
  if (context?.workspace) files.set(context.workspace, true);
  for (const item of attachments) files.set(item.name, item.kind === 'folder');
  for (const [path, folder] of files) {
    options.push({
      kind: 'entry',
      group: 'Archivos y carpetas',
      label: path.split(/[\\/]/).filter(Boolean).pop() || path,
      detail: (folder ? 'Carpeta · ' : 'Archivo · ') + path,
      token: JSON.stringify(path).replaceAll('\\\\', '\\') + ' ',
    });
  }
  const names = new Set<string>();
  for (const item of people) {
    if (
      profile?.memory_scope === 'none' ||
      item.kind !== 'entity' ||
      item.entity_type !== 'persona' ||
      item.status !== 'active'
    )
      continue;
    if (item.profile_id && item.profile_id !== profile?.id && !item.shared_with_profiles?.includes(profile?.id ?? ''))
      continue;
    if (!item.profile_id && profile?.memory_scope === 'own') continue;
    if (item.expires_at && item.expires_at <= Date.now()) continue;
    if (names.has(item.title)) continue;
    names.add(item.title);
    options.push({
      kind: 'entry',
      group: 'Personas',
      label: item.title,
      detail: 'Persona guardada en memoria',
      token: item.title + ' ',
    });
  }
  return options.filter(({ label }) => label.toLowerCase().includes(query.toLowerCase())).slice(0, 30);
}
