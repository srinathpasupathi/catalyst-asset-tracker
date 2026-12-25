'use strict';
// QR codes for the labels. No I/O.
const QRCode = require('qrcode');
const { bad } = require('./errors');

// The address of the app, as the browser of the keeper sees it.
function parseBase(value) {
  let url;
  try { url = new URL(value); } catch { throw bad('base must be the address of this app'); }
  const isLocal = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !isLocal) || url.search || url.hash || url.username || url.password || url.href.length > 200) {
    throw bad('base must be the https address of this app, without a query');
  }
  return url.href.replace(/\/+$/, '');
}

async function label(base, { id, name }) {
  const address = `${base}/a/${id}`;
  // margin 4 is the empty border that scanners need. Level M still reads with some dirt on it.
  return { id, name, address, svg: await QRCode.toString(address, { type: 'svg', errorCorrectionLevel: 'M', margin: 4 }) };
}

module.exports = { parseBase, label };
