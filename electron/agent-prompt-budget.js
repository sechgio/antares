'use strict';

const { SYSTEM_PROMPT, RENDERING_SECTION, instructionsWithoutModeGuide } = require('./agent-prompts');
const { policyPreview, autonomyDocument } = require('./agent-autonomy');
const { providerToolDefinition, profileInitialTools } = require('./agent-tool-registry');
const { requestBudget } = require('./agent-request-budget');
const { isInitialTool } = require('./agent-work');

let tokenEstimator;

const DISCOVERY_TOOLS = new Set(['tools_load', 'ask_user', 'task_plan', 'skills_read', 'agent_delegate', 'subagent_run']);

function webRequest(text) {
  if (/\b(?:sin|no)\s+(?:usar?|uses|cargar?|cargues|activar?|actives|habilitar?|habilites)\b[^.\n]{0,48}\b(?:web|internet|web_open|web_read)\b/i.test(text)) return [];
  const named = text.match(/\bweb_(?:open|read)\b/g);
  if (named) return [...new Set(named)];
  if (/\b(?:no|sin)\s+(?:abrir|abras|navegar|navegues|buscar|busques|consultar|consultes|leer|leas|visitar|visites|investigar|investigues|revisar|revises)\b/i.test(text)) return [];
  return /\b(?:abre|abras|visita|visites|navega|navegues|consulta|consultes|busca|busques|lee|leas|investiga|investigues|revisa|revises|open|visit|search|browse)\b[^.\n]{0,70}\b(?:https?:\/\/|web\b|internet\b|en línea\b)/i.test(text)
    ? ['web_open', 'web_read'] : [];
}

async function suggestedWebTools(text, tools, specs, model) {
  const names = webRequest(text);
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

const READ_TOOLS = new Set(['tools_load', 'fs_read', 'file_read', 'fs_list', 'fs_search', 'ask_user', 'skills_read', 'task_plan']);

function preferStandardCatalog(model) {
  // @external(River) Flash 1017 cobra la lectura de caché al 2 % del precio de entrada nueva.
  return model?.id === 'deepseek-ai/DeepSeek-V4.1-Flash-1017' &&
    model.workingWindow >= require('../shared/agent-context.json').workingWindow &&
    URL.parse(model.baseUrl)?.origin === 'https://api.river.ai';
}

function focusPdfTools(messages, model) {
  if (preferStandardCatalog(model)) return messages;
  const { turnInput, fileReadQuestion } = require('./agent-turn-input');
  const user = messages.find((message) => message.role === 'user');
  if (!user || !fileReadQuestion(turnInput(user))) return messages;
  if (messages.some((message) => message.role === 'user' && message !== user && !fileReadQuestion(turnInput(message)))) return messages;
  const index = messages.findIndex((message) => message.toolsAdded?.length);
  if (index < 0 || messages.slice(index + 1).some((message) => message.toolsAdded?.length || message.toolsRemoved?.length)) return messages;
  const source = messages[index];
  const names = new Set(source.toolsAdded.map((tool) => tool.name));
  if (!names.has('tools_load') || !names.has('fs_read')) return messages;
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
    tokens: system + tools + reminders,
    system,
    systemWithoutRendering,
    tools,
    reminders,
    toolCount: definitions.length,
    toolSelection: defaultNames === null ? 'all' : 'default',
  };
}

module.exports = { basePromptEstimate, initialToolsForModel, suggestedWebTools, focusPdfTools };
