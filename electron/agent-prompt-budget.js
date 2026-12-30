'use strict';

const { SYSTEM_PROMPT, RENDERING_SECTION, instructionsWithoutModeGuide } = require('./agent-prompts');
const { policyPreview, autonomyDocument } = require('./agent-autonomy');
const { providerToolDefinition, profileInitialTools } = require('./agent-tool-registry');
const { requestBudget } = require('./agent-request-budget');
const { isInitialTool } = require('./agent-work');

let tokenEstimator;

const READ_SUPPORT = ['tools_load', 'ask_user', 'task_plan', 'status_set', 'skills_read'];
const DISCOVERY_TOOLS = new Set([...READ_SUPPORT, 'agent_delegate', 'subagent_run']);

function webRequest(text) {
  if (/\b(?:sin|no)\s+(?:usar?|uses|cargar?|cargues|activar?|actives|habilitar?|habilites)\b[^.\n]{0,48}\b(?:web|internet|web_open|web_read|web_find)\b/i.test(text)) return [];
  const named = text.match(/\bweb_(?:open|read|find)\b/g);
  if (named) return namedWebTools(text, named);
  if (/\b(?:no|sin)\s+(?:abrir|abras|navegar|navegues|buscar|busques|consultar|consultes|leer|leas|visitar|visites|investigar|investigues|revisar|revises)\b/i.test(text)) return [];
  return /\b(?:abre|abras|visita|visites|navega|navegues|consulta|consultes|busca|busques|lee|leas|investiga|investigues|revisa|revises|open|visit|search|browse)\b[^.\n]{0,70}\b(?:https?:\/\/|web\b|internet\b|en línea\b)/i.test(text)
    ? ['web_open', 'web_read'] : [];
}

function namedWebTools(text, named) {
  if (/\b(?:no|sin|evita|nunca)\b[^.\n]{0,48}\bweb_find\b/i.test(text)) return [];
  if (named.includes('web_find') && /\b(?:abre|abrir|visita|visitar|open|visit)\b[^\n]{0,96}\b(?:navegador|browser)\b/i.test(text)
      && !/\b(?:no|sin|evita|nunca)\b[^.\n]{0,48}\b(?:abre|abrir|visita|visitar|open|visit)\b/i.test(text))
    return [...new Set(['web_open', ...named])];
  return [...new Set(named)];
}

function desktopRequest(text) {
  const request = text.replace(/\bsin (?:pulsar|presionar|tocar) botones\b/gi, '');
  if (/\b(?:sin|no|nunca|evita|don't|without)\b/i.test(request)) return [];
  const named = text.match(/\bcua_(?:list_windows|window_state)\b/g);
  if (named) return [...new Set(named)];
  return /\b(?:mira|observa|lista|enumera|inspecciona|revisa|lee|busca|localiza|comprueba)\b[^.\n]{0,48}\bventanas?\b[^.\n]{0,38}\b(?:windows|escritorio|activas?|abiertas?)\b/i.test(text)
    ? ['cua_list_windows', 'cua_window_state'] : [];
}

async function suggestedWebTools(text, tools, specs, model) {
  const web = webRequest(text);
  const names = web.length ? web : desktopRequest(text);
  const window = model?.workingWindow || model?.contextWindow;
  if (!names.length || !window) return [];
  const enabled = new Set(tools.map((tool) => tool.name));
  if (!enabled.has('tools_load')) return [];
  const extra = names.filter((name) => !enabled.has(name) && specs.get(name)?.module === 'computer');
  if (!extra.length) return [];
  const selected = [...enabled, ...extra].map((name) => specs.get(name)).filter(Boolean);
  const estimate = await basePromptEstimate(selected, { defaultToolNames: () => null, reminderTexts: () => [] });
  return estimate.tokens <= requestBudget(window, model.maxTokens) ? extra : [];
}

const READ_TOOLS = new Set([...READ_SUPPORT, 'fs_read', 'file_read', 'fs_list', 'fs_search']);

function computerReads(text) {
  if (/@|\b(?:crea|genera|guarda|edita|modifica|escribe|elimina|borra|ejecuta|exporta|envía|descarga|adjunta|rellena|haz clic|pulsa|presiona|compra|write|save|edit|delete|run|send|click)\b/i.test(text)) return [];
  const names = /\bweb_(?:find|read)\b/.test(text) ? webRequest(text) : desktopRequest(text);
  const explicit = text.match(/\b\w+_\w+\b/g) || [];
  return explicit.some((name) => !names.includes(name)) ? [] : names;
}

function outsideReads(block, reads) {
  if (block.type !== 'toolCall' || block.name === 'status_set' || reads.includes(block.name)) return false;
  if (block.name !== 'tools_load') return true;
  const names = block.arguments?.names;
  return !Array.isArray(names) || !names.length || names.some((name) => !reads.includes(name));
}

function needsFullCatalog(message, reads) {
  if (message.toolsRemoved?.length) return true;
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return false;
  return message.content.some((block) => outsideReads(block, reads));
}

function singleRequest(messages) {
  const { messageText } = require('./agent-turn-state');
  const { shared } = require('./agent-shared');
  const users = messages.filter((message) => message.role === 'user');
  if (users.slice(1).some((message) => !messageText(message.content).startsWith(shared.CHECK_MARKER))) return '';
  return users.length ? require('./agent-turn-input').turnInput(users[0]) : '';
}

function openPreview(page) {
  if (!page.url || !Array.isArray(page.elements) || typeof page.text !== 'string') return null;
  const summary = { ...page, projection_truncated: true };
  delete summary.text;
  delete summary.elements;
  summary.note = [page.note, 'Vista abreviada. Usa web_find para localizar el control o web_read para leer la página.'].filter(Boolean).join(' ');
  return summary;
}

function visibleResult(page) {
  if (!page.visible_label || page.matches?.length !== 1 || typeof page.matches[0] !== 'string') return null;
  const row = page.matches[0].replace(/^\d+ /, '');
  const result = { ...page, matches: [row] };
  delete result.match_format;
  return result;
}

function searchPreview(message, text) {
  if (message.isError || message.content?.length !== 1) return message;
  const [block] = message.content;
  if (block.type !== 'text' || typeof block.text !== 'string') return message;
  const open = message.toolName === 'web_open' && block.text.length >= 1000;
  const single = message.toolName === 'web_find' && /\b(?:responde|devuelve|indica|dime) (?:s[oó]lo|únicamente)\b/i.test(text)
    && !/\b(?:refs?|referencias?|identificador(?:es)?|ids?|tokens?|selector(?:es)?)\b/i.test(text);
  if (!open && !single) return message;
  const page = require('./agent-output-evidence').parseComputerResult(block.text);
  if (!page || page.error) return message;
  const summary = open ? openPreview(page) : visibleResult(page);
  return summary ? { ...message, content: [{ ...block, text: JSON.stringify(summary) }] } : message;
}

function listingPreview(message) {
  if (message.role !== 'toolResult' || message.toolName !== 'fs_list' || message.isError || message.content?.length !== 1) return message;
  const [block] = message.content;
  if (block?.type !== 'text' || typeof block.text !== 'string' || !block.text.startsWith('{')) return message;
  const data = require('./agent-output-evidence').parseComputerResult(block.text);
  if (!Array.isArray(data?.entries) || data.error || !data.entries.every((e) => typeof e?.name === 'string' && ['file', 'folder'].includes(e.type))) return message;
  const listing = { ...data, entries: data.entries.map(({ name, type }) => ({ name, type })) };
  return { ...message, content: [{ ...block, text: JSON.stringify(listing) }] };
}

function attachmentPreview(message, turn) {
  const { attachmentsOfContext, attachmentReadPaths } = require('./agent-projection');
  const { shared } = require('./agent-shared');
  const marker = '\n' + shared.ATTACHMENTS_MARKER + '\n';
  const block = message.content.find((part) => part.type === 'text' && part.text?.startsWith(shared.CONTEXT_MARKER) && part.text.includes(marker));
  const paths = attachmentReadPaths(attachmentsOfContext(block));
  if (!paths?.size) return message;
  const items = Array.from(paths, ([ref, path]) => ({ name: require('path').basename(path), path: ref, folder: false }));
  if (new Set(items.map((item) => item.name.toLowerCase())).size !== items.length) return message;
  turn.readPaths = paths;
  const text = block.text.slice(0, block.text.lastIndexOf(marker)) + marker + JSON.stringify(items);
  return { ...message, content: message.content.map((part) => part === block ? { ...block, text } : part) };
}

function fileReadView(messages, turn) {
  const index = messages.findLastIndex((m) => m.role === 'user');
  if (index < 0) return messages;
  const user = messages[index];
  const { turnInput, fileReadQuestion } = require('./agent-turn-input');
  const text = turnInput(user);
  if (/^\s*(?:lista|enumera|muestra|dime) (?:los )?(?:nombres de (?:los )?)?(?:archivos|ficheros)(?: (?:de|en) (?:la |esta )?(?:carpeta|directorio)(?: actual)?)?[.?!]?\s*$/i.test(text)) {
    return messages.map((m, i) => i > index ? listingPreview(m) : m);
  }
  if (!turn || !Array.isArray(user.content) || !/\badjuntos?\b/i.test(text) || !fileReadQuestion(text, true) ||
      /\b(?:rutas?|ubicaci[oó]n|ubicaciones|paths?|carpetas?|directorios?|verifica|comprueba)\b/i.test(text) ||
      messages.some((m, i) => i > index && m.isError) || !messages.some((m) => m.toolsAdded?.some((t) => t.name === 'fs_read'))) return messages;
  const preview = attachmentPreview(user, turn);
  return preview === user ? messages : messages.with(index, preview);
}

function focusReadTools(messages, model, turn) {
  messages = fileReadView(messages, turn);
  if (preferStandardCatalog(model)) return messages;
  const text = singleRequest(messages);
  const reads = computerReads(text);
  if (!reads.length) return focusPdfTools(messages, model);
  if (messages.some((message) => needsFullCatalog(message, reads))) return messages;
  const available = new Set(messages.flatMap((message) => (message.toolsAdded || []).map((tool) => tool.name)));
  if (!available.has('tools_load') || !reads.every((name) => available.has(name))) return messages;
  const keep = new Set([...READ_SUPPORT, ...reads]);
  const search = reads.includes('web_find') && !reads.includes('web_read');
  return messages.map((message) => {
    if (search && message.role === 'toolResult') return searchPreview(message, text);
    if (!message.toolsAdded?.length) return message;
    const toolsAdded = message.toolsAdded.filter((tool) => keep.has(tool.name));
    return toolsAdded.length === message.toolsAdded.length ? message : { ...message, toolsAdded };
  });
}

function preferStandardCatalog(model) {
  // @external(River) En Flash 1017, mantener estable el catálogo permite reutilizar el prefijo en caché.
  return model?.id === 'deepseek-ai/DeepSeek-V4.1-Flash-1017' &&
    model.workingWindow >= require('../shared/agent-context.json').workingWindow &&
    URL.parse(model.baseUrl)?.origin === 'https://api.river.ai';
}

function focusPdfTools(messages, model) {
  if (preferStandardCatalog(model)) return messages;
  const { turnInput, localReadTool } = require('./agent-turn-input');
  const { attachmentsOfContext } = require('./agent-projection');
  const users = messages.filter((message) => message.role === 'user');
  if (!users.length) return messages;
  const index = messages.findIndex((message) => message.toolsAdded?.length);
  if (index < 0 || messages.slice(index + 1).some((message) => message.toolsAdded?.length || message.toolsRemoved?.length)) return messages;
  const source = messages[index];
  const names = new Set(source.toolsAdded.map((tool) => tool.name));
  if (!names.has('tools_load') || !names.has('fs_read')) return messages;
  for (const user of users) {
    const attached = Array.isArray(user.content) && user.content.some((block) =>
      attachmentsOfContext(block).some((file) => !file.folder));
    if (!names.has(localReadTool(turnInput(user), attached))) return messages;
  }
  const loaded = messages.some((message) => message.role === 'assistant' && Array.isArray(message.content) &&
    message.content.some((block) => block.type === 'toolCall' && block.name === 'tools_load'));
  if (loaded) return messages;
  const copy = messages.slice();
  copy[index] = { ...source, toolsAdded: source.toolsAdded.filter((tool) => READ_TOOLS.has(tool.name)) };
  return copy;
}

async function initialToolsForModel(profile, specs, model) {
  const names = profileInitialTools(profile, specs);
  if (!model?.workingWindow || Array.isArray(profile?.tools)) return names;
  const selected = specs.filter((spec) => names ? names.includes(spec.name) : isInitialTool(spec.name));
  if (!selected.some((spec) => spec.name === 'tools_load')) return names;
  const budget = requestBudget(model.workingWindow, model.maxTokens);
  const base = await basePromptEstimate(selected, { defaultToolNames: () => null, reminderTexts: () => [] });
  if (base.systemWithoutRendering + base.tools <= budget) return names;
  return selected.map((spec) => spec.name).filter((name) => DISCOVERY_TOOLS.has(name));
}

async function basePromptEstimate(specs, { defaultToolNames, reminderTexts }) {
  tokenEstimator ||= await import('@earendil-works/pi-ai/utils/estimate');
  const { estimateTextTokens } = tokenEstimator;
  const defaultNames = defaultToolNames(specs);
  const selected = defaultNames === null ? specs : specs.filter((spec) => defaultNames.includes(spec.name));
  const definitions = selected.map(providerToolDefinition);
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const profileInstructions = instructionsWithoutModeGuide(SYSTEM_PROMPT);
  const variants = [SYSTEM_PROMPT, ...['ask', 'auto', 'full'].map((mode) =>
    profileInstructions + '\n\n' + autonomyDocument(mode, policyPreview(mode, byName)),
  )];
  const systemWithoutRendering = Math.max(...variants.map(estimateTextTokens));
  const system = Math.max(...variants.map((prompt) => estimateTextTokens(`${prompt}\n\n${RENDERING_SECTION}`)));
  const tools = estimateTextTokens(JSON.stringify(definitions));
  const reminders = reminderTexts().reduce((total, text) => total + estimateTextTokens(text), 0);
  return {
    systemChars: SYSTEM_PROMPT.length,
    toolsChars: JSON.stringify(definitions).length,
    tokens: system + tools + reminders,
    system,
    systemWithoutRendering,
    tools,
    reminders,
    toolCount: definitions.length,
    toolSelection: defaultNames === null ? 'all' : 'default',
  };
}

module.exports = { basePromptEstimate, initialToolsForModel, suggestedWebTools, focusPdfTools, focusReadTools, computerReads };
