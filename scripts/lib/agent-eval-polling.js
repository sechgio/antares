'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { finalAssistant } = require('./agent-eval-support');

const POLL_INTERVAL_MS = 100;

async function sendAndWait(handlers, sessionId, prompt, timeoutMs, task, attachments) {
  const sentAt = Date.now();
  let routineId;
  if (task.routine) {
    routineId = await startRoutine(handlers, sessionId, prompt, sentAt);
  } else {
    await handlers.agent_message_send({ session_id: sessionId, content: prompt, attachments });
  }
  const deadline = sentAt + timeoutMs;
  let status = { running: true, pending_approvals: [], last_error: null };
  let outcome = 'timeout';
  let routine;
  let finalListing;
  const approvals = new Set();
  let approvalWaitMs = 0;
  while (Date.now() < deadline) {
    const nextStatus = await readWhilePipeBusy(() => handlers.agent_turn_status({ session_id: sessionId }));
    if (!nextStatus) continue;
    status = nextStatus;
    for (const approval of status.pending_approvals || []) {
      const submitted = Date.now();
      approvals.add(approval.id);
      await handlers.agent_deny({ approval_id: approval.id });
      approvalWaitMs += Date.now() - Math.max(sentAt, Number(approval.created_at) || submitted);
    }
    if (!status.compacting) {
      routine = await routineStatus(handlers, sessionId, routineId, routine);
      if (status.last_error) {
        if (status.running) {
          await delay(POLL_INTERVAL_MS);
          continue;
        }
        outcome = 'error';
        break;
      }
      if (!routineId || routine) {
        const listing = await readWhilePipeBusy(() => handlers.agent_messages_list({ session_id: sessionId }));
        if (!listing) continue;
        const result = listingOutcome(listing, sentAt - 2_000, status.running);
        if (result) {
          outcome = result;
          finalListing = listing;
          break;
        }
      }
    }
    await delay(POLL_INTERVAL_MS);
  }
  if (['timeout', 'needs_input'].includes(outcome)) {
    if (!finalListing && approvals.size && !status.running) outcome = 'approval_denied';
    await handlers.agent_turn_cancel({ session_id: sessionId });
  }
  if (routineId) await handlers.agent_tasks_cancel({ id: routineId });
  const { messages, usage, questions } =
    finalListing || (await handlers.agent_messages_list({ session_id: sessionId }));
  return { messages, usage, questions, status, outcome, approvals: approvals.size, approvalWaitMs, routine };
}

async function readWhilePipeBusy(read) {
  try {
    return await read();
  } catch (error) {
    if (error?.details?.reason !== 'ipc_stdin_backpressure') throw error;
    await delay(POLL_INTERVAL_MS);
    return null;
  }
}

async function startRoutine(handlers, sessionId, prompt, sentAt) {
  const { scheduled } = await handlers.agent_tasks_save({
    session_id: sessionId,
    content: prompt,
    due_at: new Date(sentAt + 3_600_000).toISOString(),
    every_minutes: 60,
  });
  await handlers.agent_tasks_run({ id: scheduled.id });
  return scheduled.id;
}

async function routineStatus(handlers, sessionId, routineId, previous) {
  if (!routineId) return previous;
  const { tasks } = await handlers.agent_tasks_list({ session_id: sessionId });
  const run = tasks.find((task) => task.id === routineId)?.runs.at(-1);
  if (!run) return previous;
  if (run.noop) return 'noop';
  return run.status === 'delivered' ? 'done' : run.status;
}

function listingOutcome(listing, since, wasRunning) {
  if (listing.compacting) return null;
  if (listing.questions?.length) return 'needs_input';
  if (listing.running) return null;
  if (listing.resumable || listing.can_resume_summary) return wasRunning ? null : 'incomplete';
  return finalAssistant(listing.messages, since) ? 'completed' : null;
}

module.exports = { sendAndWait };
