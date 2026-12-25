'use strict';
const { bad } = require('./errors');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function parseText(value, name, min, max, lines = false) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw bad(`${name} must be text`);
  // One spelling for accents, so that search finds them. Characters that turn the
  // reading direction around are removed: they can make a name look like another one.
  const clean = value.toWellFormed().normalize('NFC').replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\r\n?/g, '\n').replace(/\p{Cc}/gu, (c) => (lines && c === '\n' ? c : ' ')).trim();
  const visible = /[^\p{Z}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(clean);
  if (clean.length < min || (min && !visible)) throw bad(`${name} is required`);
  // Check here: do not rely on the column to refuse a text that is too long.
  if (clean.length > max) throw bad(`${name} can have at most ${max} characters`);
  return clean;
}
function parsePersonId(value) {
  // Lower case only: ZCQL "=" ignores case, a unique column does not.
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{1,29}$/.test(value)) throw bad('A person id must have 2 to 30 lower-case letters, digits or hyphens, and start with a letter');
  return value;
}
function parseUuid(value, name) {
  if (typeof value !== 'string' || !UUID.test(value)) throw bad(`${name} must be a lower-case UUID`);
  return value;
}
function parseNo(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw bad(`${name} must be a whole number`);
  return value;
}

module.exports = { parseText, parsePersonId, parseUuid, parseNo };
