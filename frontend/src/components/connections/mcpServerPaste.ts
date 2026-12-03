// Lo que se pega en «Añadir servidor MCP»: una URL, un comando de arranque o un JSON de configuración
// (el bloque `mcpServers` de Claude, Cursor o VS Code, o un solo servidor). Devuelve borradores editables.

export interface KeyValue {
  key: string;
  value: string;
}

export interface McpServerDraft {
  name: string;
  transport: 'http' | 'stdio';
  url: string;
  command: string;
  args: string[];
  /** Cabeceras (http) o variables de entorno (stdio); se guardan cifradas como secretos. */
  secrets: KeyValue[];
}

export const emptyDraft = (): McpServerDraft => ({
  name: '',
  transport: 'http',
  url: '',
  command: '',
  args: [],
  secrets: [],
});

const GENERIC_LABELS = new Set([
  'mcp',
  'api',
  'www',
  'app',
  'server',
  'servers',
  'com',
  'dev',
  'io',
  'ai',
  'net',
  'org',
  'co',
]);

function titleCase(word: string): string {
  return word ? word[0].toUpperCase() + word.slice(1) : word;
}

/** Nombre legible a partir del host de la URL: `https://mcp.notion.com/mcp` → «Notion». */
export function nameFromUrl(text: string): string {
  try {
    const host = new URL(text).hostname;
    const label = host.split('.').find((part) => !GENERIC_LABELS.has(part)) ?? host;
    return titleCase(label);
  } catch {
    return '';
  }
}

/** Nombre a partir del paquete o script: `npx -y @scope/server-filesystem` → «Filesystem». */
export function nameFromCommand(command: string, args: string[]): string {
  const target = args.find((arg) => !arg.startsWith('-')) ?? command;
  const base =
    target
      .split(/[\\/]/)
      .pop()
      ?.replace(/@[^@]*$/, '')
      .replace(/\.(py|js|mjs|ts|exe)$/i, '') ?? '';
  const words = base
    .replace(/^(mcp-server-|server-|mcp-)|(-mcp-server|-mcp|-server)$/g, '')
    .split(/[-_]+/)
    .filter(Boolean);
  return words.map(titleCase).join(' ') || command;
}

/** Divide una línea de comando respetando comillas simples y dobles. */
export function splitCommandLine(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line))) out.push(match[1] ?? match[2] ?? match[3]);
  return out;
}

function stringRecord(value: unknown, what: string): KeyValue[] {
  if (value === undefined || value === null) return [];
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${what} debe ser un objeto de textos`);
  return Object.entries(value as Record<string, unknown>).map(([key, v]) => {
    if (typeof v !== 'string') throw new Error(`${what}: el valor de ${key} debe ser un texto`);
    return { key, value: v };
  });
}

function serverFromJson(name: string, raw: unknown): McpServerDraft {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error(`«${name || 'servidor'}» debe ser un objeto`);
  const config = raw as Record<string, unknown>;
  const label = typeof config.name === 'string' && config.name.trim() ? config.name.trim() : name;
  const url =
    typeof config.url === 'string'
      ? config.url.trim()
      : typeof config.serverUrl === 'string'
        ? config.serverUrl.trim()
        : '';
  if (url) {
    return {
      name: label || nameFromUrl(url),
      transport: 'http',
      url,
      command: '',
      args: [],
      secrets: stringRecord(config.headers, 'headers'),
    };
  }
  if (typeof config.command !== 'string' || !config.command.trim())
    throw new Error(`«${label || 'servidor'}» necesita url o command`);
  const args = config.args ?? [];
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string'))
    throw new Error(`args de «${label}» debe ser una lista de textos`);
  const command = config.command.trim();
  return {
    name: label || nameFromCommand(command, args as string[]),
    transport: 'stdio',
    url: '',
    command,
    args: args as string[],
    secrets: stringRecord(config.env, 'env'),
  };
}

function parseJson(text: string): McpServerDraft[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('El JSON no es válido');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('El JSON debe ser un objeto');
  const root = value as Record<string, unknown>;
  const group = root.mcpServers ?? root.servers ?? (root.mcp as Record<string, unknown> | undefined)?.servers;
  if (group && typeof group === 'object' && !Array.isArray(group)) {
    const servers = Object.entries(group as Record<string, unknown>).map(([name, raw]) => serverFromJson(name, raw));
    if (!servers.length) throw new Error('El JSON no declara ningún servidor');
    return servers;
  }
  return [serverFromJson('', root)];
}

/** Interpreta lo pegado; lanza un Error con un mensaje para el usuario si no se reconoce. */
export function parseServerPaste(input: string): McpServerDraft[] {
  const text = input.trim();
  if (!text) return [];
  if (text.startsWith('{')) return parseJson(text);
  if (/^https?:\/\//i.test(text)) {
    if (/\s/.test(text)) throw new Error('La URL no puede contener espacios');
    return [{ ...emptyDraft(), name: nameFromUrl(text), url: text }];
  }
  const [command, ...args] = splitCommandLine(text.replace(/\s*\\\r?\n\s*/g, ' '));
  if (!command) return [];
  return [{ ...emptyDraft(), transport: 'stdio', name: nameFromCommand(command, args), command, args }];
}

/** Error que impide registrar el borrador, o null si está listo. */
export function draftError(draft: McpServerDraft): string | null {
  if (!draft.name.trim()) return 'Ponle un nombre al servidor';
  if (draft.name.trim().length > 80) return 'El nombre admite hasta 80 caracteres';
  if (draft.transport === 'http') {
    if (!/^https?:\/\//i.test(draft.url.trim())) return 'La URL debe empezar por https://';
    try {
      new URL(draft.url.trim());
    } catch {
      return 'La URL no es válida';
    }
  } else if (!draft.command.trim()) {
    return 'Indica el comando que arranca el servidor';
  }
  if (draft.args.length > 32) return 'Admite hasta 32 argumentos';
  const keys = draft.secrets.filter((row) => row.key.trim() || row.value.trim());
  if (keys.some((row) => !row.key.trim()))
    return draft.transport === 'http' ? 'Cada cabecera necesita un nombre' : 'Cada variable necesita un nombre';
  return null;
}

/** Secretos listos para la API: sin filas vacías. */
export function draftSecrets(draft: McpServerDraft): Record<string, string> {
  return Object.fromEntries(draft.secrets.filter((row) => row.key.trim()).map((row) => [row.key.trim(), row.value]));
}
