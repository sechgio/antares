function useFastDispatchPolling() {
  process.env.ANTARES_DISPATCH_POLL_MS = '10';
}

function useFastAgentTiming() {
  useFastDispatchPolling();
  process.env.ANTARES_AGENT_TICK_MS = '25';
}

async function until(check, timeout = 20000, interval = 50, message = 'La espera no terminó a tiempo') {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(message);
}

module.exports = { until, useFastDispatchPolling, useFastAgentTiming };
