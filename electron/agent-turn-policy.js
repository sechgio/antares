'use strict';

const { countsAsObservation } = require('./agent-output-evidence');

const MAX_CALLS_PER_SIGNATURE = 10;
const MAX_SILENT_TURNS = 5;
const BLOCKED_DIAGNOSTIC = 'blocked';
const SILENT_TURN_NOTE =
  `El agente encadenó ${MAX_SILENT_TURNS} rondas seguidas sin avance comprobable. ` +
  'Detuve el turno para evitar un bucle; intenta enviar el encargo de nuevo.';

async function trackSilentToolRound(turn, results, api, context) {
  if (!turn.pendingSilent) return;
  turn.pendingSilent = false;
  const progressed = turn.roundProgress || await hasToolFailureProgress(results, api, context);
  turn.roundProgress = false;
  turn.silentTurns = progressed ? 0 : turn.silentTurns + 1;
}

async function hasToolFailureProgress(results, api, context) {
  try {
    for (const entry of await Promise.all((results || []).map((id) => api.entry(id, context)))) {
      const message = entry && Array.isArray(entry.model) ? entry.model[0] : null;
      if (!message || !message.isError) continue;
      const diagnostics = entry.data && Array.isArray(entry.data.diagnostics) ? entry.data.diagnostics : [];
      if (!diagnostics.some((diagnostic) => diagnostic && diagnostic.code === BLOCKED_DIAGNOSTIC)) return true;
    }
  } catch (err) {
    console.error('[agent] no se pudo revisar la ronda de herramientas:', (err && err.message) || err);
    return true;
  }
  return false;
}

function failedRead(spec, parsed, isError, exempt) {
  return isError && !exempt && parsed?.uncertain !== true &&
    spec.replay_safe === true && spec.kind === 'backend' && !spec.gated && countsAsObservation(spec);
}

function repeatedBlockedRead(turn, resultCount) {
  const { blockedRead } = turn;
  delete turn.blockedRead;
  // A mixed round may be making progress, waiting for input or trying another route.
  const same = resultCount === 1 && blockedRead && turn.previousBlockedRead === blockedRead;
  turn.previousBlockedRead = resultCount === 1 ? blockedRead : undefined;
  return Boolean(same);
}

function trackSilentTurn(message, turn, visible) {
  if (message.errorMessage || message.stopReason === 'aborted' || message.stopReason === 'error') return;
  if ((message.content || []).some((block) => block && block.type === 'toolCall')) {
    turn.pendingSilent = true;
    turn.roundProgress = false;
  } else if (visible) {
    turn.silentTurns = 0;
    turn.pendingSilent = false;
    return;
  } else {
    turn.silentTurns += 1;
  }
  if (turn.silentTurns >= MAX_SILENT_TURNS) {
    message.stopReason = 'error';
    message.errorMessage = SILENT_TURN_NOTE;
    message.content.push({ type: 'text', text: SILENT_TURN_NOTE });
  }
}

module.exports = { MAX_CALLS_PER_SIGNATURE, MAX_SILENT_TURNS, trackSilentTurn, trackSilentToolRound, failedRead, repeatedBlockedRead };
