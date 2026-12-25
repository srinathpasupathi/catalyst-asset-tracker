'use strict';
// ADMIN_KEY=... npm run race -- https://YOUR_APP_DOMAIN/server/asset_api
// Checks on your own deployment that one asset goes to one person when 20 requests
// want it at once, and that a return, a check-out and a retirement cannot mix.
// It adds test assets and a test person, and retires and switches them off at the end.
const crypto = require('node:crypto');

const ROUNDS = 3;
const TOGETHER = 20;
const base = (process.argv[2] || '').replace(/\/+$/, '');

async function call(path, headers, body) {
  const response = await fetch(`${base}/api/${path}`, {
    method: body ? 'POST' : 'GET', headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
// Catalyst can refuse a request with 429 when many run at once. Repeating is safe,
// because the key in the body stays the same.
async function patiently(...args) {
  for (let attempt = 1; ; attempt++) {
    const answer = await call(...args);
    if (answer.status < 300) return answer.body;
    if ((answer.status !== 429 && answer.status < 500) || attempt === 8) {
      throw new Error(`${args[0]} answered ${answer.status} ${answer.body.error || ''} ${answer.body.message || ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 400 + Math.random() * 400));
  }
}
const uuid = () => crypto.randomUUID();
// A short rest first, so that the requests before do not count against these.
async function together(action) {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  return Promise.all(Array.from({ length: TOGETHER }, (_, i) => action(i)));
}
function summary(answers) {
  const count = (test) => answers.filter((a) => test(a.status)).length;
  const [worked, refused, stopped] = [count((s) => s < 300), count((s) => s === 409), count((s) => s === 429 || s === 503)];
  return { worked, refused, other: answers.length - worked - refused - stopped, text: `${worked} worked, ${refused} refused, ${stopped} stopped by a limit (429 or 503), ${answers.length - worked - refused - stopped} other` };
}

async function main() {
  const admin = { 'x-admin-key': process.env.ADMIN_KEY || '' };
  if (!/^https?:\/\//.test(base) || !process.env.ADMIN_KEY) throw new Error('Usage: ADMIN_KEY=... npm run race -- https://YOUR_APP_DOMAIN/server/asset_api');
  const name = `race-${crypto.randomBytes(4).toString('hex')}`;
  const { key } = await patiently('admin/people', admin, { id: name, name: `Race test ${name}`, role: 'keeper' });
  const me = { 'x-access-key': key };
  const problems = new Set();
  const added = [];
  // Each check needs one round with clear answers. An answer that nobody expected spoils it.
  const clear = { out: false, back: false, retire: false };
  let surprise = false;
  try {
    const { types } = await patiently('me', me);
    for (let round = 1; round <= ROUNDS; round++) {
      const id = `${name}-${round}`;
      const send = (action, body = {}) => call(`assets/${id}/${action}`, me, { key: uuid(), ...body });
      added.push(id);
      await patiently('assets', me, { key: uuid(), id, name: `Race test ${round}`, type: types[0] });

      const outs = await together(() => send('out'));
      const first = summary(outs);
      console.log(`Round ${round}: ${TOGETHER} check-outs at once: ${first.text}`);
      if (first.worked > 1) problems.add('one asset was checked out more than once');
      if (first.other) surprise = true;
      if (first.worked === 1 && first.refused) clear.out = true;

      const { loan } = await patiently(`assets/${id}`, me);
      if (loan) {
        const mixed = await together((i) => (i % 2 ? send('return', { loan }) : send('out')));
        const returns = summary(mixed.filter((_, i) => i % 2));
        const again = summary(mixed.filter((_, i) => !(i % 2)));
        console.log(`         returns against check-outs: returns ${returns.text}`);
        console.log(`                                     check-outs ${again.text}`);
        if (returns.worked > 1 || again.worked > 1) problems.add('a return or a check-out counted twice');
        if (returns.other || again.other) surprise = true;
        if (returns.worked === 1 && returns.refused + again.refused) clear.back = true;
      }
      const now = await patiently(`assets/${id}`, me);
      if (now.status === 'out') await patiently(`assets/${id}/return`, me, { key: uuid(), loan: now.loan });

      const isRetire = (i) => (i + round) % 2 === 0; // so that each of them goes first in some round
      const last = await together((i) => send(isRetire(i) ? 'retire' : 'out'));
      const retired = summary(last.filter((_, i) => isRetire(i)));
      const taken = summary(last.filter((_, i) => !isRetire(i)));
      console.log(`         retire against check-outs: retire ${retired.text}`);
      console.log(`                                    check-outs ${taken.text}`);
      if (retired.worked + taken.worked > 1) problems.add('an asset was retired and checked out');
      if (retired.other || taken.other) surprise = true;
      if (retired.worked + taken.worked === 1 && retired.refused + taken.refused) clear.retire = true;

      // The history must make sense too: out and back must take turns.
      const { history } = await patiently(`assets/${id}`, me);
      const steps = history.map((h) => h.kind).filter((kind) => kind === 'out' || kind === 'returned');
      if (steps.some((kind, i) => kind !== (i % 2 ? 'returned' : 'out'))) problems.add('the history has two check-outs without a return between them');
    }
  } finally {
    for (const id of added) {
      const asset = await patiently(`assets/${id}`, me).catch(() => ({}));
      if (asset.status === 'out') await patiently(`assets/${id}/return`, me, { key: uuid(), loan: asset.loan });
      if (asset.status === 'out' || asset.status === 'in') await patiently(`assets/${id}/retire`, me, { key: uuid(), note: 'Race test' });
    }
    await patiently(`admin/people/${name}`, admin, { active: false });
  }
  const proven = !surprise && Object.values(clear).every(Boolean);
  if (problems.size) console.log(`PROBLEM: ${[...problems].join(', ')}`);
  else console.log(proven ? 'OK: one asset, one person, and nothing retired was checked out' : 'NOT PROVEN: too few clear answers, run it again');
  process.exitCode = proven && !problems.size ? 0 : 1;
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
