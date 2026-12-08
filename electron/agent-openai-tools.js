'use strict';

const { shared } = require('./agent-shared');
const mcpProxy = require('./agent-mcp-proxy');

const MAX_OPENAI_TOOLS = 128;

function limitOpenAITools(tools, called, nameOf) {
  if (tools.length <= MAX_OPENAI_TOOLS) return tools;
  const groups = [[], [], [], []];
  for (const [index, tool] of tools.entries()) {
    const name = nameOf(tool);
    const spec = shared.toolSpecs.get(name);
    if (called.has(name) || mcpProxy.META.has(name)) groups[0].push(index);
    else if (mcpProxy.isMcp(spec)) groups[3].push(index);
    else groups[spec?.gated ? 2 : 1].push(index);
  }
  groups[3].reverse();
  const retained = new Set(groups.flat().slice(0, MAX_OPENAI_TOOLS));
  return tools.filter((_, index) => retained.has(index));
}

function catalogForWindow(messages, compat) {
  const declarations = messages?.[0]?.toolsAdded || [];
  if (declarations.length <= MAX_OPENAI_TOOLS) return;
  const called = new Set(
    messages.flatMap((message) =>
      message.role === 'assistant'
        ? message.content.filter((block) => block.type === 'toolCall').map((block) => block.name)
        : [],
    ),
  );
  return limitOpenAITools(declarations, called, (tool) => tool.name).map(({ name, description, parameters }) => ({
    type: 'function',
    function: { name, description, parameters, ...(compat?.supportsStrictMode === false ? {} : { strict: false }) },
  }));
}

module.exports = { MAX_OPENAI_TOOLS, catalogForWindow, limitOpenAITools };
