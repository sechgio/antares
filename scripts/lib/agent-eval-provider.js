'use strict';

function evaluationProvider(provider, env) {
  const { AGENT_EVAL_OPENAI_API_KEY: openaiKey, AGENT_EVAL_GEMINI_API_KEY: geminiKey } = env;
  delete env.AGENT_EVAL_OPENAI_API_KEY;
  delete env.AGENT_EVAL_GEMINI_API_KEY;
  if (provider === 'eval-gemini') {
    if (!geminiKey) throw new Error('Falta AGENT_EVAL_GEMINI_API_KEY');
    return {
      provider,
      custom: true,
      style: 'openai_chat',
      default_model: 'gemini-3.5-flash-lite',
      base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
      api_key: geminiKey,
    };
  }
  if (provider !== 'openai' || !openaiKey) return null;
  const {
    providers: { openai },
  } = require('../../shared/ai-providers-catalog.json');
  return {
    provider,
    style: openai.chat.style,
    default_model: openai.chat.default_model,
    base_url: openai.base_url,
    api_key: openaiKey,
  };
}

module.exports = { evaluationProvider };
