function useFastDispatchPolling() {
  process.env.ANTARES_DISPATCH_POLL_MS = '10';
}

function useFastAgentTiming() {
  useFastDispatchPolling();
  process.env.ANTARES_AGENT_TICK_MS = '25';
}

module.exports = { useFastDispatchPolling, useFastAgentTiming };
