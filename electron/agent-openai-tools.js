'use strict';

const { shared } = require('./agent-shared');
const mcpProxy = require('./agent-mcp-proxy');

const MAX_OPENAI_TOOLS = 128;
const DEEPSEEK_REQUEST_DEPTH = 32;
const TOOL_PARAMETERS_ENVELOPE_DEPTH = 4;
const DEEPSEEK_TOOL_SCHEMA_DEPTH = DEEPSEEK_REQUEST_DEPTH - TOOL_PARAMETERS_ENVELOPE_DEPTH;

function exceedsDepth(value, remaining) {
  if (!value || typeof value !== 'object') return false;
  return remaining === 0 || Object.values(value).some((child) => exceedsDepth(child, remaining - 1));
}

function fitDeepSeekToolSchemas(payload) {
  if (!Array.isArray(payload?.tools)) return payload;
  const tools = payload.tools.map((tool) => {
    const definition = tool?.function;
    if (!exceedsDepth(definition?.parameters, DEEPSEEK_TOOL_SCHEMA_DEPTH)) return tool;
    return {
      ...tool,
      function: {
        ...definition,
        ...(definition.strict === true ? { strict: false } : {}),
        parameters: {
          type: 'object',
          description: `Los argumentos deben cumplir este JSON Schema. ${JSON.stringify(definition.parameters)}`,
        },
      },
    };
  });
  return tools.some((tool, index) => tool !== payload.tools[index]) ? { ...payload, tools } : payload;
}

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

function preserveToolBreakpoint(tools, retained) {
  const breakpoint = tools.at(-1)?.cache_control;
  const last = retained.at(-1);
  if (breakpoint && !last?.cache_control) {
    retained[retained.length - 1] = { ...last, cache_control: breakpoint };
  }
  return retained;
}

function calledOpenAITools(payload) {
  const calls = (payload.messages || []).flatMap((message) => message.tool_calls || []);
  const input = Array.isArray(payload.input) ? payload.input : [];
  return [...calls, ...input.filter((item) => item?.type === 'function_call')];
}

function capOpenAITools(payload) {
  const tools = payload && payload.tools;
  if (!Array.isArray(tools) || tools.length <= MAX_OPENAI_TOOLS) return payload;
  const nameOf = (tool) => (tool?.function || tool?.custom || tool)?.name;
  const called = new Set(calledOpenAITools(payload).map(nameOf));
  const retained = limitOpenAITools(tools, called, nameOf);
  const kept = new Set(retained);
  const dropped = tools.filter((tool) => !kept.has(tool)).map(nameOf);
  try {
    require('./app-log').appendLogEvent('WARN', 'agent_tools_capped', {
      limit: MAX_OPENAI_TOOLS,
      offered: tools.length,
      dropped: dropped.length,
      dropped_tools: dropped.slice(0, 40).join(','),
    });
  } catch { console.warn('No se pudo informar de las herramientas omitidas.'); }
  return { ...payload, tools: preserveToolBreakpoint(tools, retained) };
}

module.exports = { MAX_OPENAI_TOOLS, capOpenAITools, catalogForWindow, fitDeepSeekToolSchemas, limitOpenAITools };
