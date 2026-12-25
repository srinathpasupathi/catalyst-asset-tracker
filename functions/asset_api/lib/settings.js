'use strict';
// Checks settings.json when the function starts.
const { isZone } = require('./days');

function readSettings({ name, zone, maxLoanDays, types }) {
  const wrong = (text) => new Error(`settings.json: ${text}`);
  if (typeof name !== 'string' || !name) throw wrong('name is missing');
  if (!isZone(zone)) throw wrong('zone must be an IANA time zone such as "Europe/London"');
  if (!Number.isInteger(maxLoanDays) || maxLoanDays < 1 || maxLoanDays > 3650) throw wrong('maxLoanDays must be a whole number from 1 to 3650');
  if (!Array.isArray(types) || !types.length || types.some((t) => typeof t !== 'string' || !t.trim() || t.length > 40)) throw wrong('types needs at least one name of up to 40 characters');
  return { name, zone, maxLoanDays, types };
}

module.exports = { readSettings };
