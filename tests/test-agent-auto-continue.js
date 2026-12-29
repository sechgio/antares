'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { complete, join } = require('../electron/agent-auto-continue');
const { autoContinueMax } = require('../shared/agent-context.json');

const text = (value) => ({ type: 'text', text: value });
const response = (value, stopReason = 'length') => ({
  role: 'assistant',
  content: typeof value === 'string' ? [text(value)] : value,
  stopReason,
  usage: { input: 50, output: 10, cacheRead: 100, totalTokens: 160 },
  timestamp: 1,
});
function fixture(replies, window = 32000) {
  const calls = [];
  const prefix = {
    messages: [
      { role: 'system', content: 'instrucciones' },
      { role: 'user', content: 'consulta' },
    ],
    tools: [{ name: 'leer' }],
  };
  return {
    calls,
    turn: {},
    model: { workingWindow: window, maxTokens: 500 },
    prefix,
    options: { sessionId: 's', cacheRetention: 'long' },
    request: async (input, options) => {
      calls.push({ input, options });
      return replies.shift();
    },
  };
}

test('une la respuesta sobre el mismo prefijo y contabiliza cada tramo', async () => {
  const job = fixture([response('dos tres', 'stop')]);
  const first = response('uno dos');
  const prefix = structuredClone(job.prefix);
  await complete(first, job);
  assert.equal(first.content[0].text, 'uno dos tres');
  assert.equal(first.usage.input, 100);
  assert.equal(job.calls.length, 1);
  const { input, options } = job.calls[0];
  assert.deepEqual({ ...input, messages: input.messages.slice(0, -2) }, prefix);
  assert.equal(input.messages.at(-2).content[0].text, 'uno dos');
  assert.equal(options.sessionId, 's');
  assert.equal(options.cacheRetention, 'long');
  assert.equal(join('x'.repeat(240), 'x'.repeat(240)).length, 280);
});

test('filtra llamadas repetidas entre bloques y permite argumentos nuevos', async () => {
  const call = { type: 'toolCall', name: 'leer', id: 'a', arguments: { x: 1, y: 2 } };
  const distinct = { ...call, id: 'c', arguments: { x: 2 } };
  const job = fixture([response([call, { ...call, id: 'b', arguments: { y: 2, x: 1 } }, distinct], 'toolUse')]);
  const first = response('Inicio');
  await complete(first, job);
  assert.deepEqual(
    first.content.filter((b) => b.type === 'toolCall'),
    [call, distinct],
  );
});

test('nunca propaga una llamada parcial, solo la reemisión completa', async () => {
  const call = { type: 'toolCall', name: 'leer', id: 'c', arguments: { path: 'ok' } };
  const job = fixture([response([call], 'toolUse')]);
  const first = response([text('Inicio'), { ...call, arguments: '{"path":' }]);
  await complete(first, job);
  assert.doesNotMatch(JSON.stringify(job.calls), /toolCall/);
  assert.match(JSON.stringify(job.calls), /llamada completa/);
  assert.deepEqual(
    first.content.filter((b) => b.type === 'toolCall'),
    [call],
  );
  assert.equal(first.stopReason, 'toolUse');
});

test('conserva el parcial al agotar el límite y no reintenta errores del proveedor', async () => {
  const job = fixture(Array.from({ length: autoContinueMax }, (_, i) => response(' parte ' + i)));
  const first = response('Inicio');
  await complete(first, job);
  assert.equal(job.calls.length, 3);
  assert.match(first.content[0].text, /Inicio.*parte 2/s);
  assert.match(JSON.stringify(first.content), /límite/);
  await complete({ ...response('fallo'), errorMessage: 'fallo' }, job);
  assert.equal(job.calls.length, 3);
});

test('solicita la compactación antes de continuar si no queda espacio', async () => {
  const job = fixture([response(' final', 'stop')], 8000);
  const first = response('Inicio');
  first.usage.totalTokens = 7700;
  let compacted = 0;
  job.compact = async () => {
    assert.equal(job.calls.length, 0);
    compacted++;
    return { messages: [{ role: 'user', content: 'resumen' }] };
  };
  await complete(first, job);
  assert.equal(compacted, 1);
  assert.equal(job.calls[0].input.messages[0].content, 'resumen');
  assert.equal(first.content[0].text, 'Inicio final');
});
