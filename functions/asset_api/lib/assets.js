'use strict';
// The use cases. `store` is what lib/store.js returns.
const { randomUUID } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { AppError, bad } = require('./errors');
const { parseText, parsePersonId, parseUuid, parseNo } = require('./input');
const { local, daysBetween, addDays, parseDay } = require('./days');
const { parseBase, label } = require('./labels');
const { csvRow } = require('./csv');

const PATIENCE_MS = 10000; // how long a change waits for its turn. A choice of this example
const MAX_LABELS = 200;
const FREE = { status: 'in', holderId: '', loanNo: 0, outAt: 0, due: '' };

function parseAssetId(value) {
  // Lower case only: ZCQL "=" ignores case, a unique column does not.
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(value)) throw bad('id must have 2 to 40 lower-case letters, digits or hyphens');
  return value;
}
function assertKeeper(person) {
  if (!person.isKeeper) throw new AppError(403, 'not_keeper', 'Only a keeper can do this');
}
// Every row holds the whole asset as it was after that change. An older row can
// still be marked as live for a moment, so the highest number counts.
function newestOfEach(rows) {
  const assets = new Map();
  for (const row of rows) if (!(assets.get(row.id)?.no > row.no)) assets.set(row.id, row);
  return [...assets.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

function createAssets({ store, settings, now = Date.now, sleep = pause, log = console, patience = PATIENCE_MS }) {
  const today = () => local(now(), settings.zone).day;
  const names = async () => {
    const people = new Map((await store.listPeople()).map((p) => [p.id, p.name]));
    return (id) => people.get(id) || id;
  };
  function present(row, nameOf) {
    const late = row.due ? daysBetween(row.due, today()) : 0;
    return {
      id: row.id, name: row.name, type: row.type, serial: row.serial, status: row.status, details: row.detailsNo,
      ...(row.status === 'out' && {
        holder: { id: row.holderId, name: nameOf(row.holderId) }, loan: row.loanNo, since: new Date(row.outAt).toISOString(), due: row.due || null, daysLate: Math.max(0, late),
      }),
    };
  }
  const one = async (row) => present(row, await names());

  // The one way to change anything. The changes of one asset are numbered 1, 2, 3.
  // We read the newest row, let `decide` check the rules on it, and add the next
  // number. event_key is unique and has the number in it, so if anything happened to
  // this asset meanwhile the number is taken, and `decide` runs again and sees it.
  async function change(person, id, key, isSame, decide) {
    await store.assertUniqueColumns();
    const until = Date.now() + patience;
    for (let attempt = 1; ; attempt++) {
      const asset = await store.newest(id);
      // After the asset, not beside it. If the same request runs twice and we have
      // seen the change of the other one, we must also see its key.
      const done = await store.rowByClientKey(id, key);
      if (done) {
        // The same request again, because the first answer got lost.
        if (done.actorId !== person.id || !isSame(done)) throw new AppError(409, 'key_used', 'This key was already used for another change');
        return done;
      }
      const no = (asset?.no || 0) + 1;
      const row = { ...asset, note: '', ...decide(asset, no), id, no, token: randomUUID(), actorId: person.id, clientKey: key, at: now() };
      let failure;
      try {
        await store.insertRow(row);
      } catch (err) {
        failure = err;
      }
      // The SDK repeats an insert after a connection error, so a "duplicate" can be
      // our own row: the token tells.
      const saved = failure && await store.row(id, no);
      if (!failure || saved?.token === row.token) {
        await tidyUp(row);
        return row;
      }
      if (!saved && failure.statusCode !== 429 && failure.code !== 'DUPLICATE_VALUE') throw failure;
      if (Date.now() > until) throw new AppError(503, 'busy', 'Many people are changing this asset right now. It is safe to try again.');
      await sleep(20 + Math.random() * Math.min(attempt * 40, 300));
    }
  }

  // Takes the older rows of this asset out of the live ones. Not fatal: the highest
  // number counts anyway, and the next change of this asset tries again.
  async function tidyUp({ id, no }) {
    try {
      const old = (await store.liveRowsOf(id)).filter((row) => row.no < no);
      if (old.length) await store.markRows(old, 'old');
    } catch (err) {
      log.error(`could not mark old rows: ${err?.statusCode || ''} ${err?.code || ''}`);
    }
  }

  function mustExist(asset) {
    if (!asset) throw new AppError(404, 'not_found', 'There is no asset with this id');
    return asset;
  }
  const refuse = (code, message) => new AppError(409, code, message);
  // Changes an asset that exists. Looks once before, so that a wrong id costs no insert.
  async function changeKnown(person, rawId, body, isSame, decide) {
    const id = parseAssetId(rawId);
    const key = parseUuid(body.key, 'key');
    mustExist(await store.newest(id));
    return one(await change(person, id, key, isSame, decide));
  }

  const parseDetails = (body) => {
    if (!settings.types.includes(body.type)) throw bad(`type must be one of: ${settings.types.join(', ')}`);
    return { name: parseText(body.name, 'name', 1, 100), type: body.type, serial: parseText(body.serial, 'serial', 0, 100) };
  };
  const sameDetails = (row, d) => row.name === d.name && row.type === d.type && row.serial === d.serial;

  function parseDue(person, value) {
    if (value === undefined || value === null || value === '') {
      if (person.isKeeper) return ''; // such as a laptop that someone keeps for good
      throw bad('due is required');
    }
    const due = parseDay(value, 'due');
    if (due < today()) throw bad('due cannot be in the past');
    if (due > addDays(today(), settings.maxLoanDays)) throw bad(`due can be at most ${settings.maxLoanDays} days from today`);
    return due;
  }
  // `loan` says which check-out the person was looking at. Without it, a late click
  // on Return could end the loan of the next person.
  function assertLoan(asset, loan) {
    if (asset.status !== 'out') throw refuse('not_out', 'This asset is not checked out');
    if (asset.loanNo !== loan) throw refuse('other_loan', 'This asset was returned and checked out again meanwhile');
  }

  return {
    async me(person) {
      return {
        ...person, team: settings.name, zone: settings.zone, today: today(), types: settings.types, lastDue: addDays(today(), settings.maxLoanDays),
        ...(person.isKeeper && { people: (await store.listPeople()).filter((p) => p.active).map(({ id, name }) => ({ id, name })) }),
      };
    },

    async list() {
      const [rows, nameOf] = [await store.liveRows(), await names()];
      return { today: today(), assets: newestOfEach(rows).map((row) => present(row, nameOf)) };
    },

    async get(person, rawId) {
      const id = parseAssetId(rawId);
      if (!person.isKeeper) return one(mustExist(await store.newest(id)));
      const rows = (await store.rowsOf(id)).sort((a, b) => a.no - b.no);
      mustExist(rows[0]);
      const nameOf = await names();
      return {
        ...present(rows.at(-1), nameOf),
        history: rows.map((row) => ({
          kind: row.kind, at: new Date(row.at).toISOString(), by: nameOf(row.actorId), note: row.note,
          ...(['out', 'due'].includes(row.kind) && { holder: nameOf(row.holderId), due: row.due || null }),
          ...(['added', 'edited'].includes(row.kind) && { name: row.name, type: row.type, serial: row.serial }),
        })),
      };
    },

    async add(person, body) {
      assertKeeper(person);
      const details = parseDetails(body);
      return one(await change(person, parseAssetId(body.id), parseUuid(body.key, 'key'), (row) => row.kind === 'added' && sameDetails(row, details), (asset, no) => {
        if (asset) throw refuse('id_used', 'There is already an asset with this id');
        return { ...FREE, ...details, kind: 'added', detailsNo: no };
      }));
    },

    async edit(person, rawId, body) {
      assertKeeper(person);
      const details = parseDetails(body);
      const seen = parseNo(body.details, 'details');
      return changeKnown(person, rawId, body, (row) => row.kind === 'edited' && sameDetails(row, details), (asset, no) => {
        if (asset.detailsNo !== seen) throw refuse('changed_elsewhere', 'Someone else changed the details of this asset meanwhile');
        return { ...details, kind: 'edited', detailsNo: no };
      });
    },

    async checkOut(person, rawId, body) {
      const holderId = body.person === undefined ? person.id : parsePersonId(body.person);
      if (holderId !== person.id) {
        assertKeeper(person);
        if (!(await store.findPerson(holderId))?.active) throw bad('There is no active person with this id');
      }
      const due = parseDue(person, body.due);
      const note = parseText(body.note, 'note', 0, 300);
      return changeKnown(person, rawId, body, (row) => row.kind === 'out' && row.holderId === holderId && row.due === due, (asset, no) => {
        if (asset.status === 'retired') throw refuse('retired', 'This asset is retired');
        if (asset.status === 'out') throw refuse('already_out', 'Someone else has this asset');
        return { kind: 'out', status: 'out', holderId, due, note, loanNo: no, outAt: now() };
      });
    },

    async giveBack(person, rawId, body) {
      const loan = parseNo(body.loan, 'loan');
      const note = parseText(body.note, 'note', 0, 300);
      return changeKnown(person, rawId, body, (row) => row.kind === 'returned', (asset) => {
        assertLoan(asset, loan);
        if (asset.holderId !== person.id) assertKeeper(person);
        return { ...FREE, kind: 'returned', note };
      });
    },

    async changeDue(person, rawId, body) {
      assertKeeper(person);
      const loan = parseNo(body.loan, 'loan');
      const due = parseDue(person, body.due);
      return changeKnown(person, rawId, body, (row) => row.kind === 'due' && row.due === due, (asset) => {
        assertLoan(asset, loan);
        return { kind: 'due', due };
      });
    },

    async retire(person, rawId, body) {
      assertKeeper(person);
      const note = parseText(body.note, 'note', 0, 300);
      return changeKnown(person, rawId, body, (row) => row.kind === 'retired', (asset) => {
        if (asset.status === 'out') throw refuse('is_out', 'Someone has this asset. Return it first.');
        if (asset.status === 'retired') throw refuse('retired', 'This asset is retired already');
        return { kind: 'retired', status: 'retired', note };
      });
    },

    async restore(person, rawId, body) {
      assertKeeper(person);
      return changeKnown(person, rawId, body, (row) => row.kind === 'restored', (asset) => {
        if (asset.status !== 'retired') throw refuse('not_retired', 'This asset is not retired');
        return { ...FREE, kind: 'restored' };
      });
    },

    async labels(person, body) {
      assertKeeper(person);
      const base = parseBase(body.base);
      if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > MAX_LABELS) throw bad(`ids must have 1 to ${MAX_LABELS} asset ids`);
      const wanted = new Set(body.ids.map(parseAssetId));
      const found = newestOfEach(await store.liveRows()).filter((row) => wanted.has(row.id));
      if (found.length !== wanted.size) throw new AppError(404, 'not_found', 'One of these assets does not exist');
      return { labels: await Promise.all(found.map((row) => label(base, row))) };
    },

    async csv(person, what) {
      assertKeeper(person);
      const nameOf = await names();
      const at = (ms) => { const { day, time } = local(ms, settings.zone); return `${day} ${time}`; };
      if (what === 'assets') {
        const rows = newestOfEach(await store.liveRows()).map((row) => {
          const { holder, daysLate } = present(row, nameOf);
          return [row.id, row.name, row.type, row.serial, row.status, holder?.name || '', holder ? at(row.outAt) : '', row.due, daysLate || 0];
        });
        return { name: `assets-${today()}.csv`, text: `\uFEFF${[['id', 'name', 'type', 'serial', 'status', 'holder', `out since (${settings.zone})`, 'due', 'days late'], ...rows].map(csvRow).join('')}` };
      }
      const rows = (await store.allRows()).sort((a, b) => a.at - b.at || (a.id === b.id ? a.no - b.no : a.id < b.id ? -1 : 1))
        .map((row) => [at(row.at), row.id, row.name, row.no, row.kind, nameOf(row.actorId), row.holderId && nameOf(row.holderId), row.due, row.note]);
      return { name: `asset-history-${today()}.csv`, text: `\uFEFF${[[`time (${settings.zone})`, 'id', 'name', 'number', 'event', 'by', 'holder after it', 'due', 'note'], ...rows].map(csvRow).join('')}` };
    },
  };
}

module.exports = { createAssets };
