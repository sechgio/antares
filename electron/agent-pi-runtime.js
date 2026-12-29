'use strict';

const loaders = {
  legacy: () =>
    Promise.all([
      import('@earendil-works/pi-durable'),
      import('@earendil-works/chord/context'),
      import('@earendil-works/pi-ai'),
      import('@earendil-works/pi-ai/api/openai-completions.lazy'),
      import('@earendil-works/pi-ai/api/openai-responses.lazy'),
      import('@earendil-works/pi-ai/api/anthropic-messages.lazy'),
    ]),
  current: () =>
    Promise.all([
      import('@earendil-works/pi-durable-current'),
      import('@earendil-works/chord-current/context'),
      import('@earendil-works/pi-ai-current'),
      import('@earendil-works/pi-ai-current/api/openai-completions.lazy'),
      import('@earendil-works/pi-ai-current/api/openai-responses.lazy'),
      import('@earendil-works/pi-ai-current/api/anthropic-messages.lazy'),
    ]),
};

async function loadPi(current) {
  const [pi, chord, ai, aiOpenai, aiResponses, aiAnthropic] = await loaders[current ? 'current' : 'legacy']();
  return { current, pi, chord, ai, aiOpenai, aiResponses, aiAnthropic };
}

function selectStorage(storage, dbPath, upgrade) {
  return storage
    ? { current: upgrade === true, open: () => storage }
    : require('./agent-pi-storage').selectPiStorage(dbPath, upgrade);
}

function settingsFor(current, settings) {
  if (!current) return settings;
  return { afterFailedRun: 'continue', ...settings, progress: { persistWithinMs: 0, ...settings?.progress } };
}

module.exports = { loadPi, selectStorage, settingsFor };
