'use strict';
// The only file that talks to Catalyst.
const { setTimeout: sleep } = require('node:timers/promises');
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const PEOPLE = 'AssetPeople';
const EVENTS = 'AssetEvents';
const PAGE = 300; // the most rows ZCQL returns by default
const OVERLAP = 50;
const MAX_PAGES = 50;
const READ_ATTEMPTS = 4;
// The columns that must have "Is Unique" ticked. Without the one in AssetEvents,
// two people could check out the same laptop.
const UNIQUE_COLUMNS = [[PEOPLE, 'person_id'], [PEOPLE, 'key_hash'], [EVENTS, 'event_key']];
let uniqueColumnsChecked = false;

async function getStore(req) {
  // Admin scope, because callers have an access key and no Catalyst account. That
  // makes this function the only guard: call it with a person from identify(), or
  // after assertAdmin().
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);

  // Only SELECTs go through here, so a call that Data Store refuses with 429 can be repeated.
  async function query(table, zcql) {
    for (let attempt = 1; ; attempt++) {
      try {
        return ((await datastore.executeZCQLQuery(zcql)) || []).map((row) => row[table]);
      } catch (err) {
        if (err?.statusCode !== 429 || attempt === READ_ATTEMPTS) throw err;
        await sleep(attempt * 100 + Math.random() * 100);
      }
    }
  }

  // LIMIT counts from 1: "LIMIT 1,300" gives the first 300 rows. The pages overlap,
  // because rows can stop being live while we read, and the rest then moves up. The
  // overlap covers 50 such changes between two pages.
  async function readAll(table, where, key) {
    const rows = new Map();
    for (let page = 0; page < MAX_PAGES; page++) {
      const found = await query(table, `SELECT * FROM ${table}${where} ORDER BY ${key} ASC LIMIT ${page * (PAGE - OVERLAP) + 1},${PAGE}`);
      for (const row of found) rows.set(row[key], row);
      if (found.length < PAGE) return [...rows.values()];
    }
    throw new Error(`${table} has more rows than this app is made for`);
  }
  const events = async (where) => (await readAll(EVENTS, where, 'event_key')).map(toRow);
  const newest = async (where) => (await query(EVENTS, `SELECT * FROM ${EVENTS} WHERE ${where} ORDER BY event_no DESC LIMIT 1,1`)).map(toRow)[0];
  const person = async (where) => (await query(PEOPLE, `SELECT * FROM ${PEOPLE} WHERE ${where} LIMIT 1,1`)).map(toPerson)[0];

  return {
    async assertUniqueColumns() {
      if (uniqueColumnsChecked) return;
      for (const [table, name] of UNIQUE_COLUMNS) {
        const column = (await datastore.table(table).getAllColumns()).find((c) => c.column_name === name);
        if (!column || String(column.is_unique) !== 'true') throw new Error(`${table}.${name} must exist and have "Is Unique" ticked`);
      }
      uniqueColumnsChecked = true;
    },

    newest: (id) => newest(`asset_id = ${literal(id)}`),
    row: (id, no) => newest(`event_key = ${literal(`${id}.${int(no)}`)}`),
    rowByClientKey: (id, key) => newest(`asset_id = ${literal(id)} AND client_key = ${literal(key)}`),
    liveRows: () => events(" WHERE row_state = 'live'"),
    liveRowsOf: (id) => events(` WHERE asset_id = ${literal(id)} AND row_state = 'live'`),
    rowsOf: (id) => events(` WHERE asset_id = ${literal(id)}`),
    allRows: () => events(''),

    insertRow: (r) => datastore.table(EVENTS).insertRow({
      event_key: `${r.id}.${r.no}`,
      asset_id: r.id,
      event_no: r.no,
      row_token: r.token,
      row_state: 'live',
      event_kind: r.kind,
      asset_status: r.status,
      asset_name: r.name,
      asset_type: r.type,
      details_no: r.detailsNo,
      actor_id: r.actorId,
      client_key: r.clientKey,
      created_ms: r.at,
      // Left out when there is nothing to say.
      ...(r.serial && { serial_text: r.serial }),
      ...(r.holderId && { holder_id: r.holderId, loan_no: r.loanNo, out_ms: r.outAt }),
      ...(r.due && { due_on: r.due }),
      ...(r.note && { note_text: r.note }),
    }),
    // The only change to a row after its insert. It only ever goes away from "live",
    // and everyone writes the same value, so it does no harm if two requests do it.
    markRows: (rows, state) => datastore.table(EVENTS).updateRows(rows.slice(0, 200).map((r) => ({ ROWID: r.rowId, row_state: state }))),

    listPeople: async () => (await readAll(PEOPLE, '', 'person_id')).map(toPerson),
    findPerson: (id) => person(`person_id = ${literal(id)}`),
    findPersonByKeyHash: (hash) => person(`key_hash = ${literal(hash)}`),
    insertPerson: (p) => datastore.table(PEOPLE).insertRow(fromPerson(p)),
    // The last write wins. That is fine here, because only the admin does this.
    updatePerson: (rowId, patch) => datastore.table(PEOPLE).updateRow({ ROWID: rowId, ...fromPerson(patch) }),
  };
}

// ZCQL has no bind parameters. Only IDs, hashes and numbers are ever put into a
// query, so refuse everything else instead of trying to escape it.
function literal(value) {
  if (typeof value !== 'string' || !/^[a-z0-9.-]{1,64}$/.test(value)) throw new Error('Unsafe value for a ZCQL query');
  return `'${value}'`;
}
function int(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Unsafe number for a ZCQL query');
  return String(value);
}

const fromPerson = (p) => ({
  ...(p.id !== undefined && { person_id: p.id }),
  ...(p.name !== undefined && { person_name: p.name }),
  ...(p.role !== undefined && { person_role: p.role }),
  ...(p.keyHash !== undefined && { key_hash: p.keyHash }),
  ...(p.active !== undefined && { person_state: p.active ? 'active' : 'inactive' }),
});
const toPerson = (r) => ({ rowId: String(r.ROWID), id: r.person_id, name: r.person_name || '', role: r.person_role, keyHash: r.key_hash, active: r.person_state === 'active' });

// Data Store returns numbers as text, so convert them here.
const toRow = (r) => ({
  rowId: String(r.ROWID),
  id: r.asset_id,
  no: Number(r.event_no),
  token: r.row_token,
  kind: r.event_kind,
  status: r.asset_status,
  name: r.asset_name,
  type: r.asset_type,
  serial: r.serial_text || '',
  detailsNo: Number(r.details_no),
  holderId: r.holder_id || '',
  loanNo: Number(r.loan_no) || 0,
  outAt: Number(r.out_ms) || 0,
  due: r.due_on || '',
  note: r.note_text || '',
  actorId: r.actor_id,
  clientKey: r.client_key,
  at: Number(r.created_ms),
});

module.exports = { getStore };
