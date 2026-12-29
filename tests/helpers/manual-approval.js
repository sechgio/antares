'use strict';

const assert = require('node:assert/strict');

module.exports = function manualApproval({ session_id, call_id, method, channel, manual_only }) {
  assert.equal(channel, 'other', method);
  assert.equal(manual_only, true, method);
  assert.ok(session_id && call_id);
  return {
    approval: {
      id: 'manual-' + call_id,
      session_id,
      call_id,
      method,
      channel,
      manual_only,
      status: 'approved',
      source: 'manual',
    },
  };
};
