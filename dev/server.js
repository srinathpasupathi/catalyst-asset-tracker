'use strict';
// npm run dev: the function on this computer with a fake Catalyst behind it.
// Data is in memory, so it only listens on 127.0.0.1 and must never be deployed.
const http = require('node:http');
const crypto = require('node:crypto');
const { createFakeCatalyst, CATALYST_HEADERS } = require('./fake-catalyst');
const { TABLES } = require('./fixtures');

const PORT = Number(process.env.PORT || 3000);
const BASE = '/server/asset_api';
const ASSETS = [
  ['laptop-01', 'ThinkPad X1', 'Laptop', 'EX-1001'], ['laptop-02', 'MacBook Air', 'Laptop', 'EX-1002'], ['camera-01', 'Camera with 35 mm lens', 'Camera', 'EX-2001'],
  ['key-front', 'Front door', 'Key', ''], ['projector-01', 'Projector', 'Other', 'EX-3001'],
];

async function main() {
  const fake = createFakeCatalyst({ tables: TABLES });
  await fake.start();
  const adminKey = crypto.randomBytes(32).toString('base64url');
  process.env.ADMIN_KEY_HASH = crypto.createHash('sha256').update(adminKey).digest('hex');
  const api = require('../functions/asset_api');

  const server = http.createServer((req, res) => {
    if (!req.url.startsWith(BASE)) return res.writeHead(302, { Location: `${BASE}/` }).end();
    req.url = req.url.slice(BASE.length).replace(/^(?!\/)/, '/');
    Object.assign(req.headers, CATALYST_HEADERS);
    return api(req, res);
  });
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}${BASE}`;
  const post = async (path, headers, body) => (await fetch(`${url}/api/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  })).json();
  console.log(`${url}/\nAdmin key: ${adminKey}`);
  const keys = {};
  for (const [id, name, role] of [['emma', 'Emma Example', 'member'], ['tom', 'Tom Example', 'member'], ['mia', 'Mia Example', 'keeper']]) {
    keys[id] = (await post('admin/people', { 'x-admin-key': adminKey }, { id, name, role })).key;
    console.log(`${name} (${role}): ${keys[id]}`);
  }
  const mia = (path, body) => post(path, { 'x-access-key': keys.mia }, { key: crypto.randomUUID(), ...body });
  for (const [id, name, type, serial] of ASSETS) await mia('assets', { id, name, type, serial });
  await mia('assets/laptop-01/out', { person: 'emma', due: '', note: 'For good' });
  await mia('assets/camera-01/out', { person: 'tom', due: new Date(Date.now() + 86400000).toISOString().slice(0, 10) });
  // An overdue asset, made by changing the date in the fake table.
  await mia('assets/key-front/out', { person: 'emma', due: new Date(Date.now() + 86400000).toISOString().slice(0, 10) });
  fake.rows.AssetEvents.at(-1).due_on = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
}

main();
