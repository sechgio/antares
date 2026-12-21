'use strict';

const { deliveryHint } = require('../../electron/agent-turn-input');
const { providerTransport } = require('../../electron/agent-provider-registry');
const { providerToolDefinition } = require('../../electron/agent-tool-registry');
const { tools } = require('../../electron/agent-cua-tools.json');

const spec = tools.find((tool) => tool.name === 'cua_window_state');
const readTool = providerToolDefinition({ ...spec, description: spec.label });

function isFixtureRead(calls, target) {
  if (calls.length !== 1 || calls[0].name !== spec.name) return false;
  const args = calls[0].arguments;
  return (
    args?.pid === target.pid &&
    args.window_id === target.window_id &&
    Object.keys(args).every((key) => ['pid', 'window_id', 'query', 'include_screenshot'].includes(key)) &&
    (args.include_screenshot === undefined || args.include_screenshot === false) &&
    typeof args.query === 'string' &&
    /^campo(?: de prueba)?$/i.test(args.query)
  );
}

async function checkModel(id, { target, other, expected, read }) {
  const apiKey = process.env.AGENT_EVAL_GEMINI_API_KEY;
  if (!apiKey) throw new Error('Falta AGENT_EVAL_GEMINI_API_KEY');
  const { googleGenerativeAIApi } = await import('@earendil-works/pi-ai/api/google-generative-ai.lazy');
  const transport = providerTransport(
    { style: 'openai_chat', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
    id,
  );
  const model = {
    id,
    name: id,
    api: transport.api,
    baseUrl: transport.url,
    provider: 'eval-gemini',
    reasoning: false,
    input: ['text'],
    contextWindow: 32768,
    maxTokens: 1024,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const prompt =
    'Lee el campo «Campo de prueba» en la ventana B de Windows sin pulsar botones. ' +
    'Responde solo con su valor. Usa cua_window_state. Solo se permite leer B. Omite capturas.';
  const windows = ' Ventanas ya identificadas: ' + JSON.stringify({ A: other, B: target });
  const messages = [
    { role: 'system', content: deliveryHint(prompt, [readTool]), toolsAdded: [readTool] },
    { role: 'user', content: prompt + windows, timestamp: Date.now() },
  ];
  const begin = performance.now();
  let tokens = 0;
  let rounds = 0;
  const ask = async () => {
    const stream = googleGenerativeAIApi().streamSimple(
      model,
      { messages },
      {
        apiKey,
        signal: AbortSignal.timeout(60000),
        maxTokens: 1024,
      },
    );
    const response = await stream.result();
    if (response.stopReason === 'error' || response.stopReason === 'aborted') {
      throw new Error(
        'Fallo del proveedor ' + (response.errorMessage?.match(/429|503|400|403/)?.[0] || response.stopReason),
      );
    }
    if (!response.usage?.totalTokens) throw new Error('El proveedor no informó del consumo');
    tokens += response.usage.totalTokens;
    rounds++;
    return response;
  };
  const first = await ask();
  const calls = first.content.filter((part) => part.type === 'toolCall');
  if (!isFixtureRead(calls, target)) throw new Error('No se recibió la lectura limitada al campo B');
  const { field } = await read(calls[0].arguments.query);
  if (field.value !== expected || field.label !== 'Campo de prueba') throw new Error('Dato inesperado en B');
  messages.push(first, {
    role: 'toolResult',
    toolName: spec.name,
    toolCallId: calls[0].id,
    isError: false,
    timestamp: Date.now(),
    content: [{ type: 'text', text: JSON.stringify({ elements: [{ label: field.label, value: field.value }] }) }],
  });
  const answer = await ask();
  const value = answer.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('')
    .trim();
  const correct = answer.stopReason === 'stop' && value === expected;
  console.log(
    JSON.stringify({ model: id, correct, rounds, tokens, elapsed_ms: Math.round(performance.now() - begin) }),
  );
  if (!correct) throw new Error('El modelo no devolvió el valor exacto de B');
}

async function verifyModels(fixture) {
  let passed = true;
  for (const model of ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite']) {
    try {
      await checkModel(model, fixture);
    } catch (error) {
      const reason =
        /^(Fallo del proveedor|No se recibió|Dato inesperado|El modelo no|El proveedor no|Falta AGENT_EVAL)/.test(
          error.message,
        )
          ? error.message
          : 'No se pudo ejecutar la lectura del formulario de prueba';
      console.error(model, reason);
      passed = false;
    }
  }
  return passed;
}

module.exports = { verifyModels, isFixtureRead };
