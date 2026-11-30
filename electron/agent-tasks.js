'use strict';

const queue = require('./agent-queue');
const { DELEGATE_TOOL, delegate, startChild, userRequest, delegationBrief } = require('./agent-delegation');
const {
  CHECK_TOOL,
  TRANSCRIPT_TOOL,
  MESSAGE_TOOL,
  STOP_TOOL,
  WAKE_TOOL,
  PROGRESS_NOTE_TOOL,
  delegationActivity,
  roster,
  checkDelegations,
  readTranscript,
  sendMessage,
  progressNote,
  wakeParent,
  stopDelegation,
} = require('./agent-delegation-tools');
const {
  delegationAnswer,
  delegationReport,
  deferredDelivery,
  deferDelegations,
} = require('./agent-delegation-delivery');
const { fireEvent, fireTaskCompleted } = require('./agent-events-fire');
const { planBrief, PLAN_STATUS } = require('./agent-plan');
const { dreamTick, captureTick } = require('./agent-memory-jobs');
const {
  TOOL,
  schedule,
  saveTask,
  cancelTask,
  runTaskNow,
  respondToTask,
  verifyTask,
} = require('./agent-schedule-tools');
const { listTasks, cancelDelegations, cancelOrphanedRoutines, start, stop } = require('./agent-schedule-runner');

module.exports = {
  TOOL,
  DELEGATE_TOOL,
  CHECK_TOOL,
  MESSAGE_TOOL,
  STOP_TOOL,
  WAKE_TOOL,
  PROGRESS_NOTE_TOOL,
  TRANSCRIPT_TOOL,
  schedule,
  delegate,
  delegationAnswer,
  cancelDelegations,
  start,
  stop,
  checkDelegations,
  roster,
  sendMessage,
  stopDelegation,
  wakeParent,
  progressNote,
  startChild,
  readTranscript,
  listTasks,
  saveTask,
  cancelTask,
  cancelOrphanedRoutines,
  runTaskNow,
  respondToTask,
  verifyTask,
  queueControl: queue.queueControl,
  fireEvent,
  _internal: {
    fireTaskCompleted,
    delegationBrief,
    delegationReport,
    planBrief,
    PLAN_STATUS,
    userRequest,
    deferredDelivery,
    deferDelegations,
    delegationActivity,
    dreamTick,
    captureTick,
  },
};
