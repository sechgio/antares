'use strict';

const { execFileSync } = require('node:child_process');

let tools;
function backendTools() {
  tools ??= JSON.parse(
    execFileSync(
      'uv',
      [
        'run',
        '--locked',
        '--extra',
        'dev',
        'python',
        '-c',
        'import json; from backend.core.agent.agent_chat import local_tool_specs; print(json.dumps(local_tool_specs()))',
      ],
      { encoding: 'utf8', windowsHide: true },
    ),
  );
  return tools;
}

function backendSchema(name) {
  return structuredClone(backendTools().find((tool) => tool.name === name).inputSchema);
}

function probeSchema(properties) {
  return {
    type: 'object',
    properties: Object.fromEntries(
      Object.entries(properties).map(([key, type]) => [key, { type, description: 'Parámetro de prueba ' + key }]),
    ),
  };
}

module.exports = { backendTools, backendSchema, probeSchema };
