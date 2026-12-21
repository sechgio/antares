'use strict';

const assert = require('node:assert/strict');
const { evaluationProvider } = require('../scripts/lib/agent-eval-provider');
const env = { AGENT_EVAL_GEMINI_API_KEY: 'test-only', AGENT_EVAL_OPENAI_API_KEY: 'second' };
const provider = evaluationProvider('eval-gemini', env);
assert.equal(provider.base_url, 'https://generativelanguage.googleapis.com/v1beta/openai');
assert.equal(provider.api_key, 'test-only');
assert.equal(provider.custom, true);
assert.deepEqual(env, {});
assert.throws(() => evaluationProvider('eval-gemini', {}), /AGENT_EVAL_GEMINI_API_KEY/);
assert.equal(evaluationProvider('other', { AGENT_EVAL_GEMINI_API_KEY: 'test-only' }), null);
assert.equal(evaluationProvider('openai', { AGENT_EVAL_OPENAI_API_KEY: 'second' }).api_key, 'second');
assert.equal(evaluationProvider('openai', {}), null);

const { compare, observation } = require('../scripts/compare-agent-computer');
const make = (duration_ms, success = true) => ({
  id: 'ventana_densa',
  success,
  duration_ms,
  status: 'completed',
  model_rounds: 2,
  tokens: 80,
  uncached_tokens: 60,
  approvals_requested: 0,
  assertions: [{ id: 'result_content', pass: success }],
  request_usage: { main: { requests: 2, responses: 2, input: 40, output: 20 } },
});
const meta = { mode: 'real', provider: 'eval-gemini', model: 'test', timeout_ms: 120000 };
const pair = (a, b) => [
  { meta, results: [a] },
  { meta, results: [b] },
];
const [result] = compare([pair(make(9000), make(1000)), pair(make(1000, false), make(1000))]);
assert.equal(result.baseline.correct, 1);
assert.equal(result.baseline.perHour, 360);
assert.equal(result.baseline.tokensPerDelivery, 160);
assert.equal(result.candidate.perHour, 3600);
assert.equal(result.factor, 10);
assert.equal(result.interval95, null);
assert.equal(result.candidate.costPerDelivery, null);
assert.equal(compare([pair(make(3000, false), make(2000))])[0].factor, null);
assert.deepEqual(compare(Array.from({ length: 10 }, () => pair(make(3000), make(1000))))[0].interval95, [3, 3]);
assert.throws(() => observation({ ...meta, mode: 'mock' }, make()));
assert.throws(() => observation(meta, { ...make(100), request_usage: null }));
assert.throws(() => observation(meta, { ...make(100), duration_ms: 0 }));
assert.throws(() =>
  compare([
    [
      { meta, results: [make(20)] },
      { meta: { ...meta, model: 'otro' }, results: [make(20)] },
    ],
  ]),
);
assert.throws(() => compare([pair(make(100), { ...make(100), id: 'otro' })]));
