'use strict';

const { SYSTEM_PROMPT, RENDERING_SECTION, instructionsWithoutModeGuide } = require('./agent-prompts');
const { policyPreview, autonomyDocument } = require('./agent-autonomy');

let tokenEstimator;

async function basePromptEstimate(specs, { defaultToolNames, reminderTexts }) {
  tokenEstimator ||= await import('@earendil-works/pi-ai/utils/estimate');
  const { estimateTextTokens } = tokenEstimator;
  const defaultNames = defaultToolNames(specs);
  const selected = defaultNames === null ? specs : specs.filter((spec) => defaultNames.includes(spec.name));
  const definitions = selected.map((spec) => ({
    name: spec.name,
    description: String(spec.description || spec.name),
    parameters:
      spec.inputSchema && typeof spec.inputSchema === 'object' ? spec.inputSchema : { type: 'object', properties: {} },
  }));
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const profileInstructions = instructionsWithoutModeGuide(SYSTEM_PROMPT);
  const variants = [SYSTEM_PROMPT, ...['ask', 'auto', 'full'].map((mode) =>
    profileInstructions + '\n\n' + autonomyDocument(mode, policyPreview(mode, byName)),
  )];
  const systemWithoutRendering = Math.max(...variants.map(estimateTextTokens));
  // The default request is shorter, but the CI ceiling still covers a request with the full guide.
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

module.exports = { basePromptEstimate };
