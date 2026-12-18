'use strict';

const { SYSTEM_PROMPT, RENDERING_SECTION, instructionsWithoutModeGuide } = require('./agent-prompts');
const { policyPreview, autonomyDocument } = require('./agent-autonomy');
const { providerToolDefinition, profileInitialTools } = require('./agent-tool-registry');
const { requestBudget } = require('./agent-request-budget');
const { isInitialTool } = require('./agent-work');

let tokenEstimator;

const DISCOVERY_TOOLS = new Set(['tools_load', 'ask_user', 'task_plan', 'skills_read', 'agent_delegate', 'subagent_run']);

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

module.exports = { basePromptEstimate, initialToolsForModel };
