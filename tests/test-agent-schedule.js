'use strict';

const assert = require('node:assert/strict');
const { nextOccurrence, normalizeCalendar, windowDelay } = require('../electron/agent-schedule');

const lima = { calendar: { at_local_time: '07:30' }, timezone: 'America/Lima' };
const weekdays = { ...lima, calendar: normalizeCalendar({ at_local_time: '07:30', days_of_week: [5, 1, 2, 3, 4, 1] }) };
const ny = { ...lima, timezone: 'America/New_York' };
const next = (task, after) => new Date(nextOccurrence(task, null, Date.parse(after))).toISOString();

assert.equal(next(weekdays, '2026-02-06T12:30:00Z'), '2026-02-09T12:30:00.000Z');
assert.equal(next({ ...ny, calendar: { at_local_time: '02:30' } }, '2026-03-07T07:30:00Z'), '2026-03-09T06:30:00.000Z');
const fold = { ...ny, calendar: { cron: '30 1 * * *' } };
assert.equal(next(fold, '2026-11-01T04:00:00Z'), '2026-11-01T05:30:00.000Z');
assert.equal(next(fold, '2026-11-01T06:01:00Z'), '2026-11-02T06:30:00.000Z');

let due = Date.parse('2026-02-28T12:30:00Z');
for (let day = 1; day <= 30; day++) {
  due = nextOccurrence(ny, due, due + 23 * 60000);
  assert.equal(due, Date.UTC(2026, 2, day, day < 8 ? 12 : 11, 30));
}

const withWindow = { ...weekdays, id: 'scheduled-id', window_minutes: 120 };
const delay = windowDelay(withWindow.id, withWindow.window_minutes);
assert.ok(delay > 0 && delay <= 120 * 60000);
assert.notEqual(delay, windowDelay('another-id', 120));
assert.equal(
  nextOccurrence(withWindow, null, Date.parse('2026-02-06T12:30:00Z')),
  Date.parse('2026-02-06T12:30:00Z') + delay,
);
assert.equal(
  nextOccurrence(withWindow, null, Date.parse('2026-02-06T12:30:00Z') + delay),
  Date.parse('2026-02-09T12:30:00Z') + delay,
);

const cron = (value) => ({ ...lima, calendar: normalizeCalendar({ cron: value }) });
assert.equal(next(cron('0,30 7-9/2 * feb mon-fri'), '2026-02-06T12:00:00Z'), '2026-02-06T12:30:00.000Z');
assert.equal(next(cron('0 7 13 * 7'), '2026-02-12T00:00:00Z'), '2026-02-13T12:00:00.000Z');
assert.equal(next(cron('0 7 13 * 7'), '2026-02-13T12:00:00Z'), '2026-02-15T12:00:00.000Z');
assert.equal(next(cron('0 0 29 2 *'), '2096-03-01T00:00:00Z'), '2104-02-29T05:00:00.000Z');
for (const value of ['@daily', '0 7 * * * *', '0 25 * * *', '*/0 * * * *', '0 0 31 2 *']) {
  assert.throws(() => next(cron(value), '2026-02-06T00:00:00Z'), /cinco campos/, value);
}
assert.throws(() => normalizeCalendar({ at_local_time: '24:00' }), /HH:MM/);
assert.throws(() => normalizeCalendar({ at_local_time: '07:30', days_of_week: [7] }), /days_of_week/);
assert.equal(nextOccurrence({ interval_ms: 60_000 }, 10_000, 190_005), 250_000);
console.log('OK: calendario local, DST, cron, ventana fija e intervalos');
