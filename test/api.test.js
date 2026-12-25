'use strict';
// The real handler and the real @zcatalyst packages, against a fake Catalyst API.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createFakeCatalyst, CATALYST_HEADERS } = require('../dev/fake-catalyst');
const { TABLES } = require('../dev/fixtures');
const { createHandler } = require('../functions/asset_api/lib/app');
const jsQR = require('jsqr');
const { readSettings } = require('../functions/asset_api/lib/settings');

const FUNCTION = path.join(__dirname, '../functions/asset_api');
const STORE = require.resolve('../functions/asset_api/lib/store');
const ADMIN = 'test-admin-key';
const SETTINGS = { name: 'Test team', zone: 'Asia/Kolkata', maxLoanDays: 30, types: ['Laptop', 'Key'] };
const uuid = () => crypto.randomUUID();
const at = (text) => { clock = Date.parse(text); };
const logged = [];
let clock;
let adminKeyHash;
let settings;
let options;
let tables;
let fake;
let server;
let base;
let keys;

before(async () => {
  tables = structuredClone(TABLES);
  fake = createFakeCatalyst({ tables });
  await fake.start();
  server = http.createServer((req, res) => {
    Object.assign(req.headers, CATALYST_HEADERS);
    // Loaded for each request: tests can throw away what it remembers.
    createHandler({ getStore: require(STORE).getStore, settings: readSettings(settings), adminKeyHash, now: () => clock, log: { error: (line) => logged.push(line) }, ...options })(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await fake.stop();
});
beforeEach(async () => {
  adminKeyHash = crypto.createHash('sha256').update(ADMIN).digest('hex');
  settings = structuredClone(SETTINGS);
  options = {};
  fake.intercept = async () => undefined;
  for (const name of Object.keys(fake.rows)) fake.rows[name] = [];
  keys = {};
  at('2027-03-05T12:00:00Z'); // 17:30 in India
  for (const [id, role] of [['emma', 'member'], ['tom', 'member'], ['mia', 'keeper'], ['max', 'keeper']]) keys[id] = (await ok(admin('people', { id, name: `${id} O'Neil`, role }))).key;
  logged.length = 0;
});

async function call(method, route, body, headers = {}) {
  const response = await fetch(base + route, {
    method, headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    body: typeof body === 'string' ? body : body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text.startsWith('{') ? JSON.parse(text) : text };
}
async function ok(promise) {
  const answer = await promise;
  assert.ok(answer.status < 300, `${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body;
}
const admin = (route, body) => call(body ? 'POST' : 'GET', `/api/admin/${route}`, body, { 'x-admin-key': ADMIN });
const as = (id, route, body) => call(body ? 'POST' : 'GET', `/api/${route}`, body, { 'x-access-key': keys[id] });
const send = (who, id, action, body = {}) => as(who, `assets/${id}/${action}`, { key: uuid(), ...body });
const add = (id, more = {}) => ok(as('mia', 'assets', { key: uuid(), id, name: `Name of ${id}`, type: 'Laptop', serial: '', ...more }));
const out = (who, id, more = {}) => send(who, id, 'out', { due: '2027-03-10', ...more });
const get = (id, who = 'emma') => ok(as(who, `assets/${id}`));
const list = async () => (await ok(as('emma', 'assets'))).assets;
const count = (answers, status) => answers.filter((a) => a.status === status).length;
const errors = (answers) => answers.map((a) => a.body.error || 'ok');
const isInsert = ({ method, path: p }) => method === 'POST' && p === '/table/AssetEvents/row';
const isMark = ({ method, path: p }) => method === 'PATCH' && p === '/table/AssetEvents/row';
const rows = () => fake.rows.AssetEvents;
const live = () => rows().filter((r) => r.row_state === 'live');
const kinds = () => rows().map((r) => r.event_kind);
const people = ['emma', 'tom', 'mia', 'max'];

// Holds back the first `wanted` inserts until all of them have read the asset.
function writeTogether(wanted) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let waiting = 0;
  fake.intercept = async (c) => {
    if (isInsert(c) && waiting < wanted) { if (++waiting === wanted) release(); await gate; }
  };
}

test('main path: add, check out, new due date, return, retire, bring back', async () => {
  await add('laptop-1', { serial: 'SN 1' });
  const taken = await ok(out('emma', 'laptop-1', { note: "Emma's trip" }));
  assert.deepEqual([taken.status, taken.holder, taken.due, taken.daysLate], ['out', { id: 'emma', name: "emma O'Neil" }, '2027-03-10', 0]);
  await ok(send('mia', 'laptop-1', 'due', { loan: taken.loan, due: '2027-03-20' }));
  const changed = await get('laptop-1');
  assert.deepEqual([changed.due, changed.loan, changed.since], ['2027-03-20', taken.loan, taken.since]);
  const back = await ok(send('emma', 'laptop-1', 'return', { loan: taken.loan }));
  assert.deepEqual([back.status, back.holder], ['in', undefined]);
  await ok(send('mia', 'laptop-1', 'retire', { note: 'Broken' }));
  assert.equal((await list())[0].status, 'retired');
  await ok(send('mia', 'laptop-1', 'restore'));
  const { history } = await get('laptop-1', 'mia');
  assert.deepEqual(history.map((h) => [h.kind, h.by.slice(0, 4), h.note]), [['added', 'mia ', ''], ['out', 'emma', "Emma's trip"], ['due', 'mia ', ''], ['returned', 'emma', ''], ['retired', 'mia ', 'Broken'], ['restored', 'mia ', '']]);
  assert.equal(history[1].holder, "emma O'Neil");
  assert.equal(live().length, 1);
});

test('20 people want one laptop at once: exactly one gets it', async () => {
  for (let round = 1; round <= 5; round++) {
    const id = `laptop-${round}`;
    await add(id);
    writeTogether(20);
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => out(people[i % 4], id)));
    assert.equal(count(answers, 200), 1);
    assert.equal(errors(answers).filter((e) => e === 'already_out').length, 19);
    const winner = answers.find((a) => a.status === 200).body;
    assert.deepEqual((await get(id)).holder, winner.holder);
    assert.equal(rows().filter((r) => r.asset_id === id && r.event_kind === 'out').length, 1);
  }
});

test('return against check-out: never two holders, and a late return does not end the next loan', async () => {
  await add('laptop-1');
  const first = await ok(out('emma', 'laptop-1'));
  writeTogether(1);
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? send('mia', 'laptop-1', 'return', { loan: first.loan }) : out('tom', 'laptop-1'))));
  assert.equal(answers.filter((a, i) => i % 2 && a.status === 200).length, 1, 'one return');
  assert.ok(answers.filter((a, i) => !(i % 2) && a.status === 200).length <= 1);
  // Between two check-outs there is always a return.
  const steps = rows().sort((a, b) => a.event_no - b.event_no).map((r) => r.event_kind).slice(1);
  steps.forEach((kind, i) => assert.equal(kind, i % 2 ? 'returned' : 'out'));
  if ((await get('laptop-1')).status === 'in') await ok(out('tom', 'laptop-1'));
  // Someone still has the old page open and presses Return.
  const late = await send('mia', 'laptop-1', 'return', { loan: first.loan });
  assert.deepEqual([late.status, late.body.error], [409, 'other_loan']);
  assert.equal((await send('mia', 'laptop-1', 'due', { loan: first.loan, due: '2027-03-11' })).body.error, 'other_loan');
  assert.equal((await get('laptop-1')).holder.id, 'tom');
});

test('a retired asset cannot be checked out, also when both happen at once', async () => {
  for (let round = 1; round <= 10; round++) {
    const id = `laptop-${round}`;
    await add(id);
    writeTogether(2);
    // Each of them goes first in half of the rounds.
    const retire = () => send('mia', id, 'retire');
    const [taken, retired] = round % 2 ? await Promise.all([out('emma', id), retire()]) : (await Promise.all([retire(), out('emma', id)])).reverse();
    assert.deepEqual([taken.status, retired.status].sort(), [200, 409]);
    assert.equal(taken.status === 200 ? retired.body.error : taken.body.error, taken.status === 200 ? 'is_out' : 'retired');
    assert.equal((await get(id)).status, taken.status === 200 ? 'out' : 'retired');
    if (taken.status === 200) await ok(send('emma', id, 'return', { loan: taken.body.loan }));
    if (taken.status === 200) await ok(retire());
    for (const who of ['emma', 'mia']) assert.deepEqual([(await out(who, id)).status, (await out(who, id)).body.error], [409, 'retired']);
    assert.equal((await get(id)).status, 'retired');
  }
});

test('due dates follow the time zone of the team', async () => {
  await add('laptop-1');
  // 19:00 in UTC is already 00:30 of the next day in India.
  at('2027-03-05T18:29:00Z');
  assert.equal((await ok(as('emma', 'me'))).today, '2027-03-05');
  await ok(out('emma', 'laptop-1', { due: '2027-03-05' }));
  assert.equal((await list())[0].daysLate, 0, 'not late on the day itself');
  at('2027-03-05T18:30:00Z');
  assert.equal((await ok(as('emma', 'me'))).today, '2027-03-06');
  assert.equal((await list())[0].daysLate, 1);
  at('2027-04-04T18:29:00Z');
  assert.equal((await list())[0].daysLate, 30);
  await add('laptop-2');
  assert.equal((await out('emma', 'laptop-2', { due: '2027-04-03' })).status, 400, 'in the past');
  assert.equal((await out('emma', 'laptop-2', { due: '2027-05-05' })).status, 400, 'more than 30 days');
  await ok(out('emma', 'laptop-2', { due: '2027-05-04' }));
  // The clocks change in New York on 14 March 2027: that day has 23 hours, and still counts as one.
  settings.zone = 'America/New_York';
  at('2027-03-13T17:00:00Z');
  await add('key-1');
  await ok(out('emma', 'key-1', { due: '2027-03-13' }));
  at('2027-03-15T04:00:00Z');
  assert.equal((await get('key-1')).daysLate, 2);
});

test('who may do what', async () => {
  await add('laptop-1');
  assert.equal((await out('emma', 'laptop-1', { person: 'tom' })).status, 403, 'a member cannot check out for someone else');
  assert.equal((await out('emma', 'laptop-1', { due: '' })).status, 400, 'a member needs a due date');
  const taken = await ok(out('mia', 'laptop-1', { person: 'tom', due: '' }));
  assert.deepEqual([taken.holder.id, taken.due], ['tom', null]);
  assert.equal((await send('emma', 'laptop-1', 'return', { loan: taken.loan })).status, 403, 'only the holder or a keeper');
  for (const [action, body] of [['due', { loan: taken.loan, due: '2027-03-06' }], ['edit', { details: 1, name: 'x', type: 'Key' }], ['retire', {}], ['restore', {}]]) {
    assert.equal((await send('tom', 'laptop-1', action, body)).status, 403, action);
  }
  assert.equal((await as('tom', 'assets', { key: uuid(), id: 'x-1', name: 'x', type: 'Key' })).status, 403);
  assert.equal((await as('tom', 'csv/assets')).status, 403);
  assert.equal((await as('tom', 'csv/history')).status, 403);
  assert.equal((await as('tom', 'labels', { base, ids: ['laptop-1'] })).status, 403);
  assert.equal((await get('laptop-1', 'tom')).history, undefined);
  assert.equal((await ok(as('tom', 'me'))).people, undefined);
  assert.equal((await send('mia', 'laptop-1', 'retire')).body.error, 'is_out');
  await ok(send('tom', 'laptop-1', 'return', { loan: taken.loan }));
  await ok(admin('people/tom', { active: false }));
  assert.equal((await out('mia', 'laptop-1', { person: 'tom' })).status, 400, 'not active');
  assert.equal((await as('tom', 'assets')).status, 401);
});

test('a lost reply and a repeated request count once', async () => {
  await add('laptop-1');
  let left = 1;
  fake.intercept = async (c) => (isInsert(c) && left-- > 0 ? 'drop' : undefined);
  const { loan } = await ok(out('emma', 'laptop-1'));
  assert.deepEqual(kinds(), ['added', 'out']);
  fake.intercept = async () => undefined;
  const key = uuid();
  const returns = await Promise.all(Array.from({ length: 10 }, () => send('emma', 'laptop-1', 'return', { loan, key })));
  assert.equal(count(returns, 200), 10, JSON.stringify(errors(returns)));
  assert.equal((await send('mia', 'laptop-1', 'return', { loan, key })).body.error, 'key_used', 'the return of someone else');
  const again = uuid();
  const outs = await Promise.all(Array.from({ length: 10 }, () => out('emma', 'laptop-1', { key: again })));
  assert.equal(count(outs, 200), 10, JSON.stringify(errors(outs)));
  assert.deepEqual(kinds(), ['added', 'out', 'returned', 'out']);
  assert.equal((await out('tom', 'laptop-1', { key: again })).body.error, 'key_used', 'the key of someone else');
  assert.equal((await out('emma', 'laptop-1', { key: again, due: '2027-03-07' })).body.error, 'key_used', 'the same key for something else');
  const create = { key: uuid(), id: 'laptop-2', name: 'Two', type: 'Key' };
  const both = await Promise.all([as('mia', 'assets', create), as('mia', 'assets', create), as('max', 'assets', { ...create, key: uuid() })]);
  assert.ok(count(both, 201) >= 1 && errors(both).filter((e) => e === 'id_used').length <= 2);
  assert.equal(rows().filter((r) => r.asset_id === 'laptop-2').length, 1);
});

test('two keepers change the details: the second is told. A check-out in between is no conflict', async () => {
  const asset = await add('laptop-1');
  await ok(out('emma', 'laptop-1'));
  writeTogether(2);
  const answers = await Promise.all(['mia', 'max'].map((who) => send(who, 'laptop-1', 'edit', { details: asset.details, name: `by ${who}`, type: 'Key', serial: '' })));
  assert.deepEqual(errors(answers).sort(), ['changed_elsewhere', 'ok']);
  const now = await get('laptop-1');
  assert.deepEqual([now.status, now.holder.id, now.type], ['out', 'emma', 'Key']);
});

test('old rows that could not be marked do no harm and are marked later', async () => {
  await add('laptop-1');
  fake.intercept = async (c) => (isMark(c) ? { status: 500, code: 'INTERNAL_SERVER_ERROR' } : undefined);
  const { loan } = await ok(out('emma', 'laptop-1'));
  assert.equal(live().length, 2);
  assert.deepEqual((await list()).map((a) => a.status), ['out']);
  await ok(send('emma', 'laptop-1', 'return', { loan }));
  assert.deepEqual((await list()).map((a) => a.status), ['in']);
  fake.intercept = async () => undefined;
  await ok(out('tom', 'laptop-1'));
  assert.equal(live().length, 1);
});

test('the tenth change comes after the ninth, although "10" sorts before "9" as text', async () => {
  await add('laptop-1');
  fake.intercept = async (c) => (isMark(c) ? { status: 500, code: 'INTERNAL_SERVER_ERROR' } : undefined);
  for (let i = 0; i < 4; i++) await ok(send('emma', 'laptop-1', 'return', { loan: (await ok(out('emma', 'laptop-1'))).loan }));
  await ok(out('tom', 'laptop-1'));
  assert.equal(live().length, 10);
  assert.equal((await list())[0].holder.id, 'tom');
  assert.equal((await get('laptop-1', 'mia')).history.at(-1).holder, "tom O'Neil");
});

test('more than 300 assets are listed completely, also while they change', async () => {
  const id = (i) => `laptop-${String(i).padStart(4, '0')}`;
  for (let i = 1; i <= 650; i++) {
    rows().push({
      ROWID: String(100000 - i), event_key: `${id(i)}.1`, asset_id: id(i), event_no: '1', row_token: uuid(), row_state: 'live', event_kind: 'added', asset_status: 'in', asset_name: `n ${i}`, asset_type: 'Key',
      serial_text: null, details_no: '1', holder_id: null, loan_no: null, out_ms: null, due_on: null, note_text: null, actor_id: 'mia', client_key: uuid(), created_ms: '1',
    });
  }
  // Between the first and the second page, rows of the first page stop being live.
  let done = false;
  fake.intercept = async (c) => {
    if (!done && c.body?.query?.includes('LIMIT 251,300')) { done = true; rows().slice(0, 40).forEach((r) => { r.row_state = 'old'; }); }
  };
  const seen = new Set((await list()).map((a) => a.id));
  assert.ok(done);
  assert.equal(seen.size, 650);
});

test('a scanned label opens the page of this asset', async () => {
  await add('laptop-1', { name: '<b>One & "two"</b>' });
  await add('key-2');
  const { labels } = await ok(as('mia', 'labels', { base: `${base}/`, ids: ['key-2', 'laptop-1', 'key-2'] }));
  assert.deepEqual(labels.map((l) => l.id), ['key-2', 'laptop-1']);
  for (const { id, address, svg } of labels) {
    assert.equal(scan(svg), `${base}/a/${id}`);
    assert.equal(address, `${base}/a/${id}`);
    const page = await call('GET', `/a/${id}`);
    assert.match(page.headers.get('content-type'), /text\/html/);
  }
  for (const wrong of ['javascript:alert(1)', 'http://example.com', 'https://example.com/?a=b', 'https://example.com/#x', 'x', undefined]) {
    assert.equal((await as('mia', 'labels', { base: wrong, ids: ['key-2'] })).status, 400, String(wrong));
  }
  assert.equal((await as('mia', 'labels', { base, ids: ['nope'] })).status, 404);
  assert.equal((await as('mia', 'labels', { base, ids: [] })).status, 400);
});

// Draws the SVG as pixels and reads it the way a scanner would.
function scan(svg) {
  const size = Number(/viewBox="0 0 (\d+) /.exec(svg)[1]);
  const scale = 4;
  const pixels = new Uint8ClampedArray((size * scale) ** 2 * 4).fill(255);
  let x = 0;
  let y = 0;
  for (const [, command, a, b] of /stroke="#000000" d="([^"]*)"/.exec(svg)[1].matchAll(/([Mmh])([\d.]+)(?: ([\d.]+))?/g)) {
    if (command === 'M') [x, y] = [Number(a), Number(b)];
    if (command === 'm') x += Number(a);
    if (command === 'h') {
      for (let py = (y - 0.5) * scale; py < (y + 0.5) * scale; py++) for (let px = x * scale; px < (x + Number(a)) * scale; px++) pixels.fill(0, (py * size * scale + px) * 4, (py * size * scale + px) * 4 + 3);
      x += Number(a);
    }
  }
  return jsQR(pixels, size * scale, size * scale)?.data;
}

test('CSV: local times, days late, and names that look like formulas', async () => {
  await add('laptop-1', { name: '=HYPERLINK("x")', serial: '+1;=2' });
  await add('key-2');
  await ok(out('emma', 'laptop-1', { due: '2027-03-06', note: '@note\n=x' }));
  at('2027-03-08T12:00:00Z');
  const assets = await as('mia', 'csv/assets');
  const name = '"\'=HYPERLINK(""x"")"';
  assert.equal(assets.body, `"id","name","type","serial","status","holder","out since (Asia/Kolkata)","due","days late"\r\n`
    + '"key-2","Name of key-2","Laptop","","in","","","","0"\r\n'
    + `"laptop-1",${name},"Laptop","'+1;'=2","out","emma O'Neil","2027-03-05 17:30","2027-03-06","2"\r\n`);
  // Spreadsheets need the mark at the start to read names such as Zoë. text() hides it.
  const raw = await (await fetch(`${base}/api/csv/assets`, { headers: { 'x-access-key': keys.mia } })).arrayBuffer();
  assert.equal(Buffer.from(raw).toString('hex', 0, 3), 'efbbbf');
  assert.match(assets.headers.get('content-disposition'), /assets-2027-03-08\.csv/);
  const history = (await as('mia', 'csv/history')).body.split('\r\n');
  assert.equal(history.length, 5);
  assert.equal(history[3], `"2027-03-05 17:30","laptop-1",${name},"2","out","emma O'Neil","emma O'Neil","2027-03-06","'@note =x"`);
});

test('every route needs a key, and a replaced key stops working', async () => {
  await add('laptop-1');
  for (const headers of [{}, { 'x-access-key': 'asset_wrong' }, { 'x-access-key': keys.mia.toUpperCase() }, { 'x-admin-key': ADMIN }]) {
    for (const route of ['me', 'assets', 'assets/laptop-1', 'csv/assets', 'csv/history']) assert.equal((await call('GET', `/api/${route}`, undefined, headers)).status, 401, route);
    for (const route of ['assets', 'labels', 'assets/laptop-1/out', 'assets/laptop-1/return', 'assets/laptop-1/retire']) assert.equal((await call('POST', `/api/${route}`, {}, headers)).status, 401, route);
  }
  assert.equal((await call('GET', '/api/admin/people', undefined, { 'x-access-key': keys.mia })).status, 401);
  const old = keys.tom;
  keys.tom = (await ok(admin('people/tom', { newKey: true }))).key;
  assert.equal((await call('GET', '/api/assets', undefined, { 'x-access-key': old })).status, 401);
  await ok(as('tom', 'assets'));
  const seen = JSON.stringify([await ok(as('mia', 'me')), await get('laptop-1', 'mia'), await ok(admin('people'))]);
  assert.doesNotMatch(seen, /[0-9a-f]{64}|keyHash|asset_/);
  adminKeyHash = undefined;
  assert.equal((await admin('people')).status, 503);
});

test('bad input is refused and saves nothing', async () => {
  const good = { key: uuid(), id: 'laptop-1', name: 'x', type: 'Key' };
  for (const more of [{ key: 'x' }, { id: 'Laptop' }, { id: 'a' }, { id: 'a.1' }, { id: "a' OR 1=1" }, { id: 'x'.repeat(41) }, { name: '' }, { name: 'x'.repeat(101) }, { type: 'Car' }, { serial: 5 }]) {
    assert.equal((await as('mia', 'assets', { ...good, ...more })).status, 400, JSON.stringify(more).slice(0, 50));
  }
  await add('laptop-1');
  assert.equal((await as('mia', 'assets', good)).body.error, 'id_used');
  for (const more of [{ due: 'tomorrow' }, { due: '2027-02-30' }, { due: "2027-03-10'" }, { person: "x'" }, { person: 'nobody' }, { note: 'x'.repeat(301) }, { key: undefined }]) assert.equal((await out('mia', 'laptop-1', more)).status, 400, JSON.stringify(more).slice(0, 50));
  assert.equal((await out('emma', 'nope')).status, 404);
  assert.equal((await as('emma', 'assets/nope')).status, 404);
  assert.equal((await send('mia', 'laptop-1', 'return', { loan: 1 })).body.error, 'not_out');
  assert.equal((await send('mia', 'laptop-1', 'return')).status, 400);
  assert.equal((await send('mia', 'laptop-1', 'restore')).body.error, 'not_retired');
  assert.equal((await call('POST', '/api/assets', 'a=b', { 'x-access-key': keys.mia, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal(rows().length, 1);
});

test('nothing is saved if a column is not unique', async () => {
  delete require.cache[STORE];
  tables.AssetEvents.event_key.unique = false;
  try {
    assert.equal((await as('mia', 'assets', { key: uuid(), id: 'laptop-1', name: 'x', type: 'Key' })).status, 500);
    assert.match(logged[0], /AssetEvents\.event_key must exist and have "Is Unique" ticked/);
    assert.equal(rows().length, 0);
  } finally {
    tables.AssetEvents.event_key.unique = true;
  }
});

test('a busy Data Store: calls are tried again, and the last answer is 503', async () => {
  await add('laptop-1');
  let left = 3;
  fake.intercept = async (c) => ((isInsert(c) || c.path === '/query') && left-- > 0 ? { status: 429, code: 'TOO_MANY_REQUESTS' } : undefined);
  await ok(out('emma', 'laptop-1'));
  options = { patience: 0 };
  fake.intercept = async (c) => (isInsert(c) ? { status: 429, code: 'TOO_MANY_REQUESTS' } : undefined);
  const answer = await send('mia', 'laptop-1', 'due', { loan: 2, due: '2027-03-06' });
  assert.deepEqual([answer.status, answer.body.error], [503, 'busy']);
  fake.intercept = async () => ({ status: 500, code: 'SECRET_THING' });
  const broken = await as('emma', 'assets');
  assert.equal(broken.status, 500);
  assert.doesNotMatch(JSON.stringify(broken.body), /SECRET/);
  assert.doesNotMatch(logged.join(), /oauthtoken|x-zc|asset_[A-Za-z0-9_-]{43}/);
});

test('the page runs only its own script', async () => {
  const { headers, body } = await call('GET', '/');
  const script = /<script>([\s\S]*)<\/script>/.exec(body)[1];
  const policy = headers.get('content-security-policy');
  assert.ok(policy.includes(crypto.createHash('sha256').update(script).digest('base64')));
  assert.doesNotMatch(policy, /unsafe/);
  assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|document\.write/);
});

test('settings.json is valid, and mistakes in it stop the function', () => {
  readSettings(require('../functions/asset_api/settings.json'));
  for (const more of [{ name: '' }, { zone: 'Mars/Base' }, { zone: undefined }, { maxLoanDays: 0 }, { maxLoanDays: '30' }, { types: [] }, { types: [''] }]) {
    assert.throws(() => readSettings({ ...SETTINGS, ...more }), /settings\.json/);
  }
});

test('SDK rules: always a scope and an app, exact versions', () => {
  const source = fs.readdirSync(path.join(FUNCTION, 'lib')).map((name) => fs.readFileSync(path.join(FUNCTION, 'lib', name), 'utf8')).join('\n');
  assert.doesNotMatch(source, /new Datastore\(\s*\)/);
  assert.ok([...source.matchAll(/zcAuth\.init\(([^)]*)\)/g)].every((m) => m[1].includes('scope:')));
  for (const version of Object.values(require('../functions/asset_api/package.json').dependencies)) assert.match(version, /^\d+\.\d+\.\d+$/);
});

test('text is saved with one spelling for accents and without characters that turn it around', async () => {
  const asset = await add('laptop-1', { name: 'Zoe\u0308 \u202Eexe.gpj\u2066' });
  assert.equal(asset.name, 'Zo\u00EB exe.gpj');
  for (const name of ['\u202E', '\u200B\u2060', '\u3164']) assert.equal((await as('mia', 'assets', { key: uuid(), id: 'laptop-2', name, type: 'Laptop', serial: '' })).status, 400);
});

test('the tables: the README has the same columns, and no table needs more than two unique VarChar columns', () => {
  const unique = { unique: true, max: 10 };
  assert.throws(() => createFakeCatalyst({ tables: { T: { a: unique, b: unique, c: unique } } }), /two unique/);
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  for (const [name, columns] of Object.entries(TABLES)) {
    const section = readme.split(`\n\`${name}\`\n`)[1].split('\n\n')[0];
    const found = [...section.matchAll(/^\| `(\w+)` \| ([^|]+) \| (.*)\|$/gm)].map(([, column, type, more]) => [column, type, more.includes('Is Unique')]);
    const wanted = Object.entries(columns).map(([column, c]) => [column, c.int ? 'BigInt' : c.max > 255 ? 'Text' : `VarChar, ${c.max}`, Boolean(c.unique)]);
    assert.deepEqual(found, wanted);
  }
});
