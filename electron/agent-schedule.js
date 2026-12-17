'use strict';

const { createHash } = require('node:crypto');

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const CRON_EXAMPLE = 'Usa cron de cinco campos, por ejemplo «30 7 * * 1-5».';

function cronField(field, min, max, names = []) {
  const values = new Set();
  for (const item of field.split(',')) {
    const part = item.replace(/[A-Z]+/g, (name) => (names.includes(name) ? String(names.indexOf(name) + min) : name));
    const match = /^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(part);
    if (!match || (match[1] === '*' && match[2])) throw new Error(CRON_EXAMPLE);
    const first = match[1] === '*' ? min : Number(match[1]);
    const last = match[2] ? Number(match[2]) : match[1] === '*' || match[3] ? max : first;
    const step = Number(match[3] || 1);
    if (first < min || last > max || first > last || !step) throw new Error(CRON_EXAMPLE);
    for (let value = first; value <= last; value += step) values.add(value);
  }
  return values;
}

function calendarRule(calendar) {
  if (calendar.at_local_time) {
    const [hour, minute] = calendar.at_local_time.split(':').map(Number);
    return {
      slots: [60 * hour + minute],
      matches: (date) => !calendar.days_of_week || calendar.days_of_week.includes(date.getUTCDay()),
    };
  }
  const fields = calendar.cron.toUpperCase().split(' ');
  if (fields.length !== 5) throw new Error(CRON_EXAMPLE);
  const minutes = cronField(fields[0], 0, 59);
  const hours = cronField(fields[1], 0, 23);
  const days = cronField(fields[2], 1, 31);
  const months = cronField(fields[3], 1, 12, 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' '));
  const weekdays = cronField(fields[4], 0, 7, 'SUN MON TUE WED THU FRI SAT'.split(' '));
  if (weekdays.has(7)) weekdays.add(0);
  const anyDay = fields[2].startsWith('*') || fields[4].startsWith('*');
  return {
    slots: [...hours].flatMap((hour) => [...minutes].map((minute) => 60 * hour + minute)).sort((a, b) => a - b),
    matches: (date) => {
      const day = days.has(date.getUTCDate());
      const weekday = weekdays.has(date.getUTCDay());
      return months.has(date.getUTCMonth() + 1) && (anyDay ? day && weekday : day || weekday);
    },
  };
}

function normalizeCalendar({ at_local_time, days_of_week, cron }) {
  if (cron !== undefined) {
    if (at_local_time !== undefined || days_of_week !== undefined || typeof cron !== 'string' || cron.length > 128) {
      throw new Error(`Para cron, omite at_local_time y days_of_week. ${CRON_EXAMPLE}`);
    }
    return { cron: cron.trim().replace(/\s+/g, ' ') };
  }
  if (at_local_time === undefined && days_of_week === undefined) return null;
  if (typeof at_local_time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(at_local_time.trim())) {
    throw new Error('Usa at_local_time en formato HH:MM, por ejemplo «07:30».');
  }
  if (days_of_week === undefined) return { at_local_time: at_local_time.trim() };
  if (
    !Array.isArray(days_of_week) ||
    !days_of_week.length ||
    days_of_week.length > 7 ||
    !days_of_week.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)
  ) {
    throw new Error('Usa days_of_week con días de 0 (domingo) a 6 (sábado), por ejemplo [1,2,3,4,5].');
  }
  return { at_local_time: at_local_time.trim(), days_of_week: [...new Set(days_of_week)].sort((a, b) => a - b) };
}

function windowDelay(id, minutes) {
  if (!minutes) return 0;
  return createHash('sha256').update(id).digest().readUInt32BE() % (minutes * MINUTE + 1);
}

function isRecurring(task) {
  return task.interval_ms > 0 || !!task.calendar;
}

function nextOccurrence(task, dueAt, now) {
  if (!task.calendar) return dueAt + (Math.floor((now - dueAt) / task.interval_ms) + 1) * task.interval_ms;
  const { slots, matches } = calendarRule(task.calendar);
  const minGap = task.calendar_min_minutes || 0;
  if (slots.some((slot, index) => index > 0 && slot - slots[index - 1] < minGap)) {
    throw new Error(`Un agente no puede programarse rutinas cada menos de ${minGap} minutos`);
  }
  const delay = windowDelay(task.id, task.window_minutes);
  const after = Math.max(now, dueAt === null ? now : dueAt + Math.max(0, minGap * MINUTE - 1)) - delay;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: task.timezone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  });
  const localStamp = (utc) => {
    const parts = Object.fromEntries(formatter.formatToParts(utc).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  };
  const start = Math.floor(localStamp(after) / DAY) * DAY;
  // @external(Gregorian calendar) Eight years also reaches the next leap day across a non-leap century year.
  for (let day = start; day <= start + 8 * 366 * DAY; day += DAY) {
    if (!matches(new Date(day))) continue;
    const samples = [day - DAY, day, day + DAY, day + 2 * DAY];
    const offsets = [...new Set(samples.map((utc) => localStamp(utc) - utc))].sort((a, b) => b - a);
    for (const slot of slots) {
      const wall = day + slot * MINUTE;
      const utc = offsets.map((offset) => wall - offset).find((candidate) => localStamp(candidate) === wall);
      if (utc !== undefined && utc > after) return utc + delay;
    }
  }
  throw new Error(`No hay una próxima fecha en el calendario. ${CRON_EXAMPLE}`);
}

module.exports = { isRecurring, nextOccurrence, normalizeCalendar, windowDelay };
