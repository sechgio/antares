'use strict';

const appLog = require('../electron/app-log');
const { assert, finish } = require('./helpers/harness');

const { usageCounts, withCacheTelemetry } = require('../electron/agent-cache-telemetry');
const { modelDefinition, withWorkingWindow } = require('../electron/agent-provider-registry');

const USAGE = { input: 10, output: 2, cacheRead: 30, cacheWrite: 5, totalTokens: 47 };

function fakeApi(usage = USAGE) {
  const queue = [];
  const stream = (_model, _context, options) => {
    const payload = queue.shift();
    return {
      result: async () => {
        await options?.onPayload?.(payload, {});
        return { usage: { ...usage } };
      },
    };
  };
  return { api: withCacheTelemetry({ stream, streamSimple: stream }), queue };
}

function system(text, cached = false) {
  return [{ type: 'text', text, ...(cached ? { cache_control: { type: 'ephemeral' } } : {}) }];
}

function user(text, cached = false) {
  return { role: 'user', content: [{ type: 'text', text, ...(cached ? { cache_control: { type: 'ephemeral' } } : {}) }] };
}

const assistant = { role: 'assistant', content: [{ type: 'text', text: 'respuesta' }] };
const tools = [{ type: 'function', function: { name: 'fs_read', description: 'lee', parameters: { type: 'object' } } }];

async function testClaudeCache(latest) {
  const { anthropicMessagesApi } = await import('@earendil-works/pi-ai/api/anthropic-messages.lazy');
  const api = await withWorkingWindow(withCacheTelemetry(anthropicMessagesApi()));
  const model = modelDefinition(
    { provider: 'anthropic', style: 'anthropic_messages', base_url: 'https://api.anthropic.com' },
    'claude-sonnet-4-6',
    'anthropic-messages',
  );
  for (const [delegated, baseUrl, cacheRetention, expected] of [
    [false, model.baseUrl, 'long', { type: 'ephemeral', ttl: '1h' }],
    [true, model.baseUrl, 'long', { type: 'ephemeral' }],
    [true, 'https://proxy.example/v1', 'long', { type: 'ephemeral', ttl: '1h' }],
    [true, model.baseUrl, 'none', undefined],
  ]) {
    const sessionId = delegated ? 'cache-test-delegate' : 'cache-test-coordinator';
    let cacheControl;
    const fetch = async (_url, init) => {
      cacheControl = JSON.parse(init.body).messages.at(-1).content.at(-1).cache_control;
      const message = {
        id: 'message-cache-test',
        model: model.id,
        usage: {
          input_tokens: 10,
          cache_read_input_tokens: 30,
          cache_creation_input_tokens: 5,
          cache_creation: { ephemeral_1h_input_tokens: cacheControl?.ttl === '1h' ? 5 : 0 },
        },
      };
      const stream = [
        { type: 'message_start', message },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Listo' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
        { type: 'message_stop' },
      ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    };
    const context = { messages: [{ role: 'user', content: 'Encargo de prueba', timestamp: 1 }] };
    const events = api.streamSimple({ ...model, baseUrl }, context, {
      apiKey: 'test-key', sessionId, delegated, cacheRetention, fetch,
    });
    const streamTypes = [];
    for await (const event of events) streamTypes.push(event.type);
    const result = await events.result();
    const usage = latest('agent.cache_usage');
    const prefix = latest('agent.cache_prefix');
    const firstText = latest('agent.first_text');
    assert(firstText.request_id === usage.request_id && firstText.duration_ms >= usage.first_token_ms &&
      firstText.duration_ms <= usage.duration_ms, 'el primer texto se mide aparte del primer delta');
    assert(result.stopReason === 'stop' && streamTypes.includes('text_delta') && streamTypes.at(-1) === 'done',
      'el adaptador sigue entregando los eventos y el resultado de Claude');
    assert(JSON.stringify(cacheControl) === JSON.stringify(expected) &&
      usage.cache_retention === (expected && !expected.ttl ? 'short' : cacheRetention),
      'Claude directo pide cinco minutos al delegar, conserva una hora en el coordinador y respeta destino y none');
    assert(usage.prompt === 45 && usage.input === 10 && usage.cache_read === 30 &&
      usage.cache_write_1h === (expected?.ttl === '1h' ? 5 : 0) &&
      usage.scope === prefix.scope && usage.request_hash === prefix.request_hash &&
      Number.isFinite(usage.first_token_ms) && usage.first_token_ms >= 0 && usage.duration_ms >= usage.first_token_ms,
      'el uso de Claude separa las escrituras de una hora y mide el primer token y la duración');
  }
}

async function main() {
  const events = [];
  const originalAppendLogEvent = appLog.appendLogEvent;
  appLog.appendLogEvent = (level, event, fields) => { events.push({ level, event, fields }); };
  const latest = (name) => {
    const entry = [...events].reverse().find((item) => item.event === name);
    return entry ? { event: entry.event, ...entry.fields } : null;
  };
  const send = async (api, queue, sessionId, body, options = {}, model = {}, context = {}) => {
    queue.push(body);
    return api.streamSimple(model, context, { sessionId, ...options }).result();
  };
  try {
    const { api, queue } = fakeApi();
    const session = 'cache-telemetry-session-1';

    await send(api, queue, session, { system: system('prompt estable', true), tools, messages: [user('contenido privado', true)] });
    let prefix = latest('agent.cache_prefix');
    assert(prefix && prefix.event === 'agent.cache_prefix' && prefix.break === 'initial'
      && prefix.messages === 1 && prefix.tools === 1 && prefix.system_blocks === 1
      && prefix.system_json_chars > 0 && prefix.tools_json_chars > 0,
    'la primera petición abre el prefijo con system, tools e historial contados');
    assert(/^[0-9a-f]{16}$/.test(prefix.system_hash) && /^[0-9a-f]{16}$/.test(prefix.tools_hash)
      && /^[0-9a-f]{16}$/.test(prefix.history_hash) && /^[0-9a-f]{16}$/.test(prefix.session),
    'el log lleva hashes del prefijo y de la sesión');
    assert(!JSON.stringify(prefix).includes('contenido privado') && !JSON.stringify(prefix).includes('prompt estable'),
      'el log no incluye contenido del usuario ni del sistema');

    for (const kind of ['memory_flush', 'compaction']) {
      await send(api, queue, undefined, { messages: [user('historial sintético')] }, {
        antaresRequest: { kind, sessionId: session }, cacheRetention: 'none',
      });
      const usage = latest(`agent.${kind}_usage`);
      assert(usage?.prompt === 45 && usage.session === prefix.session,
        `el uso de ${kind} se registra por separado sin un identificador de caché del proveedor`);
      assert(latest('agent.cache_prefix').request_id === prefix.request_id && !JSON.stringify(usage).includes(session),
        `la operación interna ${kind} no altera el prefijo ni registra el identificador original`);
    }
    const eventCount = events.length;
    await send(api, queue, undefined, { messages: [user('historial sintético')] }, {
      antaresRequest: { kind: 'unknown', sessionId: session },
    });
    assert(events.length === eventCount, 'una operación interna desconocida no crea eventos de uso');

    await send(api, queue, session, { system: system('prompt estable'), tools, messages: [user('contenido privado'), assistant] });
    prefix = latest('agent.cache_prefix');
    assert(prefix.break === 'none' && prefix.messages === 2 && prefix.previous_messages === 1,
      'mover cache_control y ampliar el historial conserva el prefijo');

    const { SYSTEM_PROMPT, withCurrentInstructions } = require('../electron/agent-prompts');
    const base = { role: 'system', sections: { instructions: '<instructions>\n' + SYSTEM_PROMPT + '\n</instructions>' } };
    const visual = user('Crea un dashboard');
    for (const history of [[visual], [visual, assistant, user('Gracias')]]) {
      const [header, ...messages] = withCurrentInstructions([base, ...history]);
      assert(JSON.stringify(messages[0]).includes('<rendering>'), 'la guía se añade al primer pedido visual');
      await send(api, queue, 'cache-telemetry-visual', { system: system(header.sections.instructions), tools, messages });
    }
    assert(latest('agent.cache_prefix').break === 'none', 'el turno sin visualización conserva el prefijo completo');

    const openRouter = 'cache-telemetry-openrouter-claude';
    await send(api, queue, openRouter, { tools, messages: [user('encargo visible', true)] });
    await send(api, queue, openRouter, {
      tools,
      messages: [{ role: 'user', content: 'encargo visible' }, assistant, user('continúa', true)],
    });
    assert(latest('agent.cache_prefix').break === 'none',
      'mover un marcador de OpenRouter conserva el prefijo al volver a serializar como texto');
    await send(api, queue, openRouter, { tools, messages: [user('encargo modificado'), assistant, user('continúa', true)] });
    assert(latest('agent.cache_prefix').history_index === 0, 'un cambio real del texto sigue rompiendo el prefijo');

    await send(api, queue, session, { system: system('prompt cambiado'), tools, messages: [user('contenido privado'), assistant] });
    prefix = latest('agent.cache_prefix');
    assert(prefix.break === 'system' && prefix.history_index === null,
      'un cambio en el system rompe el prefijo por system');

    await send(api, queue, session, { system: system('prompt cambiado'), tools: [...tools, {
      type: 'function', function: { name: 'fs_write', description: 'escribe', parameters: { type: 'object' } },
    }], messages: [user('contenido privado'), assistant] });
    prefix = latest('agent.cache_prefix');
    assert(prefix.break === 'tools' && prefix.tools === 2,
      'un cambio en tools rompe el prefijo por tools');

    await send(api, queue, session, { system: system('prompt cambiado'), tools: [...tools, {
      type: 'function', function: { name: 'fs_write', description: 'escribe', parameters: { type: 'object' } },
    }], messages: [user('contenido privado'), { role: 'assistant', content: [{ type: 'text', text: 'otra respuesta' }] }] });
    prefix = latest('agent.cache_prefix');
    assert(prefix.break === 'history' && prefix.history_index === 1,
      'un cambio en el historial informa el índice donde se rompe el prefijo');

    const usage = latest('agent.cache_usage');
    assert(usage && usage.event === 'agent.cache_usage' && usage.cache_read === 30 && usage.input === 10
      && usage.cache_write === 5 && usage.prompt === 45 && usage.cache_read_percent === 66.7,
    'el usage registra tokens y el porcentaje leído de caché');
    assert(usage.request_hash === prefix.request_hash && usage.request_id === prefix.request_id,
      'uso y prefijo identifican la misma llamada');
    assert(JSON.stringify(usageCounts({ ...USAGE, cost: { total: 99 }, content: 'privado' })) ===
      JSON.stringify({ input: 10, output: 2, cache_read: 30, cache_write: 5 }),
    'la agregación recibe solo los cuatro contadores y no el costo del proveedor ni contenido');
    assert(events.some((entry) => entry.level === 'INFO' && entry.event === 'agent.cache_prefix'),
      'el prefijo se escribe en el log estructurado con nivel INFO');

    await send(api, queue, 'cache-telemetry-session-2', { system: system('prompt estable'), tools, messages: [user('otro')] });
    assert(latest('agent.cache_prefix').break === 'initial', 'cada sesión compara solo con su petición anterior');

    const routed = 'cache-telemetry-routed';
    const primary = { provider: 'custom', api: 'openai-completions', id: 'grok-4', baseUrl: 'https://api.x.ai/v1' };
    const endpoint = { ...primary, baseUrl: 'https://proxy.example/v1' };
    const body = { model: 'grok-4', messages: [user('hola')], prompt_cache_key: 'private-routing-key' };
    await send(api, queue, routed, body, {}, primary);
    const original = latest('agent.cache_prefix');
    await send(api, queue, routed, body, {}, endpoint);
    const changedEndpoint = latest('agent.cache_prefix');
    assert(changedEndpoint.break === 'initial' && changedEndpoint.session === original.session &&
      changedEndpoint.request_hash !== original.request_hash, 'un cambio de endpoint abre otra serie de caché');
    await send(api, queue, routed, { ...body, model: 'otro' }, {}, primary);
    assert(latest('agent.cache_prefix').break === 'initial', 'el modelo del payload también delimita la caché');
    await send(api, queue, routed, body, {}, primary);
    const repeated = latest('agent.cache_prefix');
    assert(repeated.break === 'none' && repeated.request_hash === original.request_hash &&
      repeated.request_id !== original.request_id && !JSON.stringify(events).includes('private-routing-key'),
      'se retoma la comparación del destino original y la clave de caché queda fuera de los logs');

    const rebuilding = 'cache-telemetry-rebuilds';
    const checkpoint = user('The conversation history before this point was compacted into the following summary:\n<summary>Seguimos.</summary>');
    const toolOutput = { role: 'toolResult', toolCallId: 'call-1', content: [{ type: 'text', text: 'resultado' }] };
    const pruned = { ...toolOutput, content: [{ type: 'text', text: '[Resultado de fs_read omitido para ahorrar contexto: 3500 caracteres]' }] };
    await send(api, queue, rebuilding, { messages: [user('antes'), toolOutput] });
    await send(api, queue, rebuilding, { messages: [checkpoint, toolOutput] }, {}, {}, { messages: [checkpoint, toolOutput] });
    const compacted = latest('agent.cache_prefix');
    assert(compacted.break === 'history' && compacted.expected_rebuild === 'compaction' && compacted.request_gap_ms >= 0,
      'un checkpoint nuevo identifica una reconstrucción esperada sin inferir el TTL real');
    await send(api, queue, rebuilding, { messages: [checkpoint, pruned] }, {}, {}, { messages: [checkpoint, pruned] });
    assert(latest('agent.cache_prefix').expected_rebuild === 'tool_pruning',
      'un cambio de historial causado por poda tiene su propio diagnóstico');

    const openai = 'cache-telemetry-session-openai';
    const responses = 'responses-session';
    for (const [instructions, input, change] of [
      ['a', 'hola', 'initial'],
      ['a', 'adiós', 'history'],
      ['b', 'adiós', 'system'],
      ['b', [user('consulta')], 'history'],
      ['b', [user('consulta'), { type: 'function_call', name: 'leer' }], 'none'],
      ['b', [user('consulta'), { type: 'function_call_output', output: 'fin' }], 'history'],
    ]) {
      await send(api, queue, responses, { instructions, input });
      const logged = latest('agent.cache_prefix');
      assert(logged.break === change && logged.system_blocks === 1 &&
        logged.messages === (Array.isArray(input) ? input.length : 1), 'Responses distingue ' + change);
    }
    await send(api, queue, openai, { messages: [{ role: 'system', content: 'prompt' }, user('hola')] });
    assert(latest('agent.cache_prefix').break === 'initial' && latest('agent.cache_prefix').system_blocks === 1,
      'un system al frente de messages también cuenta como prefijo');
    await send(api, queue, openai, { messages: [{ role: 'system', content: 'prompt' }, user('hola'), assistant] });
    assert(latest('agent.cache_prefix').break === 'none' && latest('agent.cache_prefix').previous_messages === 1,
      'el formato OpenAI conserva el prefijo al ampliar el historial');

    await send(api, queue, 'cache-telemetry-session-blocks', {
      system: [...system('uno'), { type: 'text', text: 'dos' }], messages: [],
    });
    assert(latest('agent.cache_prefix').system_blocks === 2, 'cada bloque del system cuenta por separado');

    const before = events.length;
    await send(api, queue, undefined, { system: system('sin sesión'), tools, messages: [] });
    assert(events.length === before, 'sin sessionId no se registra telemetría');

    const zero = fakeApi({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 });
    await send(zero.api, zero.queue, 'cache-telemetry-zero', { messages: [] });
    const zeroUsage = latest('agent.cache_usage');
    assert(zeroUsage.prompt === 0 && zeroUsage.cache_read_percent === null,
      'sin prompt el porcentaje de caché es null');
    assert(zeroUsage.first_token_ms === null && Number.isFinite(zeroUsage.duration_ms),
      'un resultado sin deltas no registra tiempo al primer token');

    await testClaudeCache(latest);

    const caller = fakeApi();
    await send(caller.api, caller.queue, 'cache-telemetry-caller', { tools, messages: [] }, {
      onPayload: async (payload) => {
        payload.tools = [...payload.tools, {
          type: 'function', function: { name: 'fs_write', description: 'escribe', parameters: { type: 'object' } },
        }];
        return payload;
      },
    });
    assert(latest('agent.cache_prefix').tools === 2,
      'la telemetría observa el payload devuelto por el onPayload del llamador');

    const lru = fakeApi();
    for (let i = 0; i < 257; i += 1) {
      await send(lru.api, lru.queue, `cache-telemetry-lru-${i}`, { messages: [] });
    }
    await send(lru.api, lru.queue, 'cache-telemetry-lru-0', { messages: [] });
    assert(latest('agent.cache_prefix').break === 'initial',
      'el mapa olvida la sesión más antigua al superar 256');
  } finally {
    appLog.appendLogEvent = originalAppendLogEvent;
  }

  finish();
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
