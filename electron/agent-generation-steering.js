'use strict';

const active = new Map();

function interruptGeneration(conversationId) {
  active.get(conversationId)?.abort();
}

async function hasQueuedSteer(api, context, InboxDoc) {
  const inbox = await api.snapshot(InboxDoc, api.conversationId, context);
  return inbox?.items.some((item) => item.mode === 'steer' && !require('./agent-attention').marked(item.content)) ?? false;
}

function supersedeResponse(message) {
  message.content = (message.content || []).filter((block) => block.type === 'text' && block.text);
  message.stopReason = 'stop';
  message.antaresSuperseded = true;
  delete message.errorMessage;
  return message;
}

function unstartedResponse(model) {
  return {
    role: 'assistant',
    provider: model.provider,
    model: model.id,
    api: model.api,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    timestamp: Date.now(),
  };
}

function steerableStream(model, options, request, openStream) {
  const { conversationId } = request;
  const interrupt = new AbortController();
  const signal = AbortSignal.any([options.signal, interrupt.signal]);
  let result;
  let partial;
  return {
    result: async () => result,
    async *[Symbol.asyncIterator]() {
      active.set(conversationId, interrupt);
      try {
        if (await request.pendingSteer()) interrupt.abort();
        if (interrupt.signal.aborted) {
          result = supersedeResponse(unstartedResponse(model));
          return;
        }
        const events = openStream({ ...options, signal });
        for await (const event of events) {
          if (interrupt.signal.aborted) continue;
          if (event.partial) partial = event.partial;
          yield event;
        }
        result = await events.result();
      } catch (error) {
        if (!interrupt.signal.aborted || options.signal.aborted) throw error;
      } finally {
        if (active.get(conversationId) === interrupt) active.delete(conversationId);
      }
      if (interrupt.signal.aborted)
        result = supersedeResponse({ ...(result || unstartedResponse(model)), content: partial?.content });
    },
  };
}

module.exports = { hasQueuedSteer, interruptGeneration, steerableStream, supersedeResponse };
