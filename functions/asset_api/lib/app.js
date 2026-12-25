'use strict';
const { AppError, bad } = require('./errors');
const { createAssets } = require('./assets');
const { assertAdmin, identify, createPeople } = require('./people');
const { page, PAGE_HEADERS } = require('./page');

const MAX_BODY_BYTES = 32 * 1024;

function createHandler({ getStore, settings, adminKeyHash, now, log = console, ...options }) {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      const parts = url.pathname.split('/').filter(Boolean);

      // /a/ID is what the QR label opens. It is the same page.
      if (req.method === 'GET' && (!parts.length || (parts.length === 2 && parts[0] === 'a'))) {
        res.writeHead(200, PAGE_HEADERS);
        return res.end(page);
      }
      if (parts[0] !== 'api') throw noRoute();
      if (parts[1] === 'admin') {
        assertAdmin(req, adminKeyHash);
        return await admin(req, res, parts.slice(2));
      }

      const store = await getStore(req);
      const person = await identify(req, store);
      const assets = createAssets({ store, settings, now, log, ...options });
      const [, what, id, action] = parts;

      if (req.method === 'GET') {
        if (what === 'me' && parts.length === 2) return send(res, 200, await assets.me(person));
        if (what === 'assets' && parts.length === 2) return send(res, 200, await assets.list());
        if (what === 'assets' && parts.length === 3) return send(res, 200, await assets.get(person, id));
        if (what === 'csv' && parts.length === 3 && ['assets', 'history'].includes(id)) {
          const { name, text } = await assets.csv(person, id);
          res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
          return res.end(text);
        }
      }
      if (req.method === 'POST') {
        if (what === 'labels' && parts.length === 2) return send(res, 200, await assets.labels(person, await readJson(req)));
        if (what === 'assets' && parts.length === 2) return send(res, 201, await assets.add(person, await readJson(req)));
        const run = { out: 'checkOut', return: 'giveBack', due: 'changeDue', edit: 'edit', retire: 'retire', restore: 'restore' }[action];
        if (what === 'assets' && parts.length === 4 && run) return send(res, 200, await assets[run](person, id, await readJson(req)));
      }
      throw noRoute();
    } catch (err) {
      if (err instanceof AppError) return send(res, err.status, { error: err.code, message: err.message, ...err.more });
      // Chosen fields only: an SDK error can hold the request headers. Never send this to the caller.
      log.error(`asset_api failed: ${err?.statusCode || ''} ${err?.code || ''} ${err?.message}`);
      if (err?.statusCode === 429) {
        res.setHeader('Retry-After', '2');
        return send(res, 503, { error: 'busy', message: 'Too many requests at the moment. It is safe to try again.' });
      }
      return send(res, 500, { error: 'server_error', message: 'Something went wrong. It is safe to try again.' });
    }
  };

  async function admin(req, res, parts) {
    if (parts[0] !== 'people' || parts.length > 2) throw noRoute();
    const people = createPeople(await getStore(req));
    if (req.method === 'GET' && parts.length === 1) return send(res, 200, await people.list());
    if (req.method !== 'POST') throw noRoute();
    if (parts.length === 1) return send(res, 201, await people.add(await readJson(req)));
    return send(res, 200, await people.change(parts[1], await readJson(req)));
  }
}

const noRoute = () => new AppError(404, 'not_found', 'No such route');

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new AppError(415, 'not_json', 'Send Content-Type: application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new AppError(413, 'too_large', 'Body is too large');
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw bad('Body is not valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Body must be a JSON object');
  return body;
}

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
function send(res, status, body) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

module.exports = { createHandler };
