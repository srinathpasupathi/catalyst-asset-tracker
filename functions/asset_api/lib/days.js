'use strict';
// Dates in the time zone of the team. No I/O.
//
// A due date is a day, not a moment. It is over when the day is over for the team,
// so "today" must come from the team's time zone and not from the server's clock.
const { bad } = require('./errors');

const formats = new Map();
function format(zone) {
  if (!formats.has(zone)) {
    formats.set(zone, new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }));
  }
  return formats.get(zone);
}
// What the calendar and the clock on the wall show.
function local(ms, zone) {
  const p = Object.fromEntries(format(zone).formatToParts(ms).map(({ type, value }) => [type, value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
function isZone(zone) {
  if (typeof zone !== 'string' || !/^(UTC|[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/.test(zone)) return false;
  try {
    return Boolean(format(zone));
  } catch {
    return false;
  }
}

// Counting is done on dates in UTC, where every day has 24 hours.
const utc = (day) => Date.parse(`${day}T00:00:00Z`);
const daysBetween = (from, to) => Math.round((utc(to) - utc(from)) / 86400000);
const addDays = (day, count) => new Date(utc(day) + count * 86400000).toISOString().slice(0, 10);

function parseDay(value, name) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value) || Number.isNaN(utc(value)) || new Date(utc(value)).toISOString().slice(0, 10) !== value) {
    throw bad(`${name} must be a date such as 2027-03-01`);
  }
  return value;
}

module.exports = { local, isZone, daysBetween, addDays, parseDay };
