'use strict';
const $ = (id) => document.getElementById(id);

// Everything from the server is added as text, never as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const button = (text, onclick, plain) => el('button', { type: 'button', textContent: text, onclick, className: plain ? 'plain' : '' });
const line = (text, className = '') => el('p', { textContent: text, className });
function notice(message, isBad = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('bad', isBad);
}

// The page is at BASE/ and, for a scanned label, at BASE/a/ID.
const [, BASE, scanned] = /^(.*?)(?:\/a\/([a-z0-9-]+))?\/*$/.exec(location.pathname);
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
let key = sessionStorage.getItem('asset-key') || localStorage.getItem('asset-key');
let me;
let assets = [];

async function request(path, body) {
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(`${BASE}/api/${path}`, {
        method: body ? 'POST' : 'GET', headers: { 'x-access-key': key, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
      });
    } catch {
      if (attempt < 3) { await wait(attempt * 500); continue; } // the key in the body makes this safe
      throw new Error('No connection to the server. Please try again.');
    }
    if (response.ok) return response;
    // Catalyst can answer 429 before the function runs. That is not our JSON.
    if ((response.status === 429 || response.status === 503) && attempt < 4) { await wait(attempt * 700 + Math.random() * 500); continue; }
    const { error, message } = await response.json().catch(() => ({}));
    throw Object.assign(new Error((error && message) || 'The server is busy. Please try again.'), { status: response.status, code: error });
  }
}
const api = async (path, body) => (await request(path, body)).json();

const dayName = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const moment = (iso) => new Date(iso).toLocaleString(undefined, { timeZone: me.zone, dateStyle: 'medium', timeStyle: 'short' });
const days = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
function where(asset) {
  if (asset.status !== 'out') return line({ in: 'Available', retired: 'Retired' }[asset.status], 'small');
  const text = `With ${asset.holder.name}${asset.due ? `, due ${dayName(asset.due)}` : ', no due date'}`;
  return asset.daysLate ? el('p', { className: 'small' }, `${text}. `, el('span', { className: 'late', textContent: `${days(asset.daysLate)} late` })) : line(text, 'small');
}

// ---- list ----

async function load() {
  ({ assets } = await api('assets'));
  show();
}
function shown() {
  const text = $('search').value.normalize('NFC').trim().toLowerCase();
  const filter = $('filter').value;
  return assets.filter((a) => {
    if (filter === 'mine' ? a.holder?.id !== me.id : filter === 'current' ? a.status === 'retired' : a.status !== filter) return false;
    return [a.id, a.name, a.type, a.serial, a.holder?.name || ''].some((value) => value.toLowerCase().includes(text));
  });
}
const row = (asset) => el('li', {}, el('div', { className: 'top' },
  el('button', { type: 'button', className: 'open', textContent: asset.name, onclick: () => open(asset.id) }), el('span', { className: 'small', textContent: `${asset.type}, ${asset.id}` })), where(asset));
function show() {
  const late = assets.filter((a) => a.daysLate).sort((a, b) => b.daysLate - a.daysLate);
  $('overdue').hidden = !late.length;
  $('overdue-title').textContent = `Overdue (${late.length})`;
  $('overdue-list').replaceChildren(...late.map(row));
  const list = shown();
  $('count').textContent = list.length === 1 ? '1 asset' : `${list.length} assets`;
  $('assets').replaceChildren(...list.map(row));
}
$('search').addEventListener('input', show);
$('filter').addEventListener('change', show);

// ---- one asset ----

const field = (label, props, tag = 'input') => el('label', {}, label, el(tag, props));
const choice = (label, name, options, value) => {
  const select = el('select', { name }, ...options.map(([id, text]) => new Option(text, id)));
  if (value !== undefined) select.value = value;
  return el('label', {}, label, select);
};
const noteField = () => field('Note (optional)', { name: 'note', maxLength: 300, autocomplete: 'off' });
const dueField = (value) => field(me.isKeeper ? 'Due (empty: no due date)' : 'Due', { name: 'due', type: 'date', min: me.today, max: me.lastDue, required: !me.isKeeper, value: value || '' });

// A form that sends one change. Its key stays the same until something in it is
// changed, so trying again after an error cannot do it twice.
function form(title, fields, text, path, more, done) {
  let changeKey = crypto.randomUUID();
  const node = el('form', {}, ...(title ? [el('h3', { textContent: title })] : []), ...fields, el('button', { textContent: text }));
  node.addEventListener('input', () => { changeKey = crypto.randomUUID(); });
  node.addEventListener('submit', async (event) => {
    event.preventDefault();
    const buttons = [...$('dialog').querySelectorAll('button')];
    buttons.forEach((b) => { b.disabled = true; });
    $('problem').textContent = '';
    try {
      const saved = await api(path, { ...Object.fromEntries(new FormData(node)), ...more, key: changeKey });
      notice(done);
      await load();
      await open(saved.id);
    } catch (err) {
      // Something has changed elsewhere: show how it is now.
      if (err.status === 409 && err.code !== 'id_used') await Promise.all([load(), open(path.split('/')[1])]).catch(() => {});
      $('problem').textContent = err.message;
    } finally {
      buttons.forEach((b) => { b.disabled = false; });
    }
  });
  return node;
}
const VERBS = { added: 'added it', edited: 'changed the details', out: 'checked it out', returned: 'took it back', due: 'changed the due date', retired: 'retired it', restored: 'brought it back into use' };

const detailFields = (asset = {}) => [
  field('Name', { name: 'name', maxLength: 100, required: true, autocomplete: 'off', value: asset.name || '' }),
  choice('Type', 'type', [...new Set([...me.types, ...(asset.type ? [asset.type] : [])])].map((t) => [t, t]), asset.type),
  field('Serial number (optional)', { name: 'serial', maxLength: 100, autocomplete: 'off', value: asset.serial || '' }),
];

async function open(id) {
  const asset = await api(`assets/${id}`).catch((err) => { notice(err.message, true); });
  if (!asset) return;
  const path = `assets/${id}`;
  const parts = [line(`${asset.type}, ${asset.id}${asset.serial ? `, serial number ${asset.serial}` : ''}`, 'small'), where(asset)];
  if (asset.status === 'out') {
    parts.push(line(`Since ${moment(asset.since)}`, 'small'));
    if (me.isKeeper || asset.holder.id === me.id) parts.push(form('', [noteField()], 'Return', `${path}/return`, { loan: asset.loan }, `${asset.name} is back.`));
    if (me.isKeeper) parts.push(form('Change the due date', [dueField(asset.due)], 'Save', `${path}/due`, { loan: asset.loan }, 'Due date changed.'));
  }
  if (asset.status === 'in') {
    const person = me.isKeeper ? [choice('Person', 'person', me.people.map((p) => [p.id, p.name]), me.id)] : [];
    parts.push(form('', [...person, dueField(), noteField()], 'Check out', `${path}/out`, {}, `${asset.name} is checked out.`));
  }
  if (me.isKeeper) {
    parts.push(el('details', {}, el('summary', { textContent: 'Details and label' }), form('', detailFields(asset), 'Save', `${path}/edit`, { details: asset.details }, 'Details saved.'),
      el('p', { className: 'row' }, button('Print the label', () => printLabels([id]), true))));
    if (asset.status === 'in') parts.push(el('details', {}, el('summary', { textContent: 'Retire' }), form('', [noteField()], 'Retire this asset', `${path}/retire`, {}, `${asset.name} is retired.`)));
    if (asset.status === 'retired') parts.push(form('', [], 'Bring back into use', `${path}/restore`, {}, `${asset.name} is in use again.`));
    parts.push(el('details', { id: 'history' }, el('summary', { textContent: 'History' }), el('ol', { className: 'list' }, ...asset.history.reverse().map((h) => el('li', {},
      line(`${h.by} ${VERBS[h.kind]}${h.holder ? ` for ${h.holder}` : ''}${h.holder ? (h.due ? `, due ${dayName(h.due)}` : ', no due date') : ''}`), line(moment(h.at), 'small'),
      ...(h.name ? [line([h.name, h.type, h.serial].filter(Boolean).join(', '), 'small')] : []), ...(h.note ? [line(h.note, 'box')] : []))))));
  }
  showDialog(asset.name, parts);
}
function showDialog(title, parts) {
  $('heading').textContent = title;
  $('problem').textContent = '';
  $('detail').replaceChildren(...parts);
  if (!$('dialog').open) $('dialog').showModal();
}
$('close').addEventListener('click', () => $('dialog').close());

// ---- for keepers ----

$('new').addEventListener('click', () => showDialog('New asset', [form('', [
  field('ID, as it will stand on the label', { name: 'id', required: true, maxLength: 40, pattern: '[a-z0-9][a-z0-9\\-]{1,39}', title: 'Lower-case letters, digits and hyphens, such as laptop-07', autocomplete: 'off' }),
  ...detailFields(),
], 'Add', 'assets', {}, 'Asset added.')]));

async function printLabels(ids) {
  try {
    if (!ids.length) throw new Error('There is no asset in this list.');
    $('labels').replaceChildren(); // from the last time. Some browsers print later, so not right after print()
    const { labels } = await api('labels', { base: location.origin + BASE, ids });
    const images = labels.map(({ id, name, svg }) => {
      const img = el('img', { alt: '', src: `data:image/svg+xml,${encodeURIComponent(svg)}` });
      $('labels').append(el('div', { className: 'label' }, img, el('span', {}, el('strong', { textContent: name }), el('br'), id)));
      return img.decode();
    });
    await Promise.all(images);
    if ($('dialog').open) $('dialog').close();
    print();
  } catch (err) {
    notice(err.message, true);
    $('problem').textContent = err.message;
  }
}
$('print').addEventListener('click', () => printLabels(shown().map((a) => a.id)));

// A link cannot send the key as a header, so fetch the file and save it from here.
async function download(what) {
  try {
    const response = await request(`csv/${what}`);
    const link = el('a', { href: URL.createObjectURL(await response.blob()), download: `${what}-${me.today}.csv` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  } catch (err) {
    notice(err.message, true);
  }
}
$('csv-assets').addEventListener('click', () => download('assets'));
$('csv-history').addEventListener('click', () => download('history'));

// ---- key ----

async function start(remember) {
  $('key-form').hidden = Boolean(key);
  if (!key) return;
  try {
    me = await api('me');
    (remember ? localStorage : sessionStorage).setItem('asset-key', key);
    document.title = `Assets of ${me.team}`;
    $('title').textContent = document.title;
    $('name').textContent = me.name;
    $('keeper').hidden = !me.isKeeper;
    await load();
    $('app').hidden = $('who').hidden = false;
    if (scanned) await open(scanned);
  } catch (err) {
    if (err.status === 401) forget();
    notice(err.message, true);
  }
}
function forget() {
  key = null;
  sessionStorage.removeItem('asset-key');
  localStorage.removeItem('asset-key');
  if ($('dialog').open) $('dialog').close();
  $('app').hidden = $('who').hidden = true;
  for (const id of ['assets', 'overdue-list', 'detail']) $(id).replaceChildren();
  $('key-form').hidden = false;
}
$('key-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const { elements } = event.currentTarget;
  key = elements.key.value.trim();
  const remember = elements.remember.checked;
  event.currentTarget.reset();
  notice('');
  start(remember);
});
$('forget').addEventListener('click', forget);

// Coming back to the page after a while shows what others have done, and a new day.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !key || !me || $('dialog').open) return;
  try { me = await api('me'); await load(); } catch (err) { if (err.status === 401) { forget(); notice(err.message, true); } }
});
start(false);
