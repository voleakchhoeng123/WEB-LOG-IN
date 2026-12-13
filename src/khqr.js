// Bakong KHQR: a QR code for the exact amount of an order, which any Cambodian bank app can pay
// (ABA, ACLEDA, Wing, Bakong ...). The QR text follows the EMVCo / KHQR layout. When a Bakong Open API token is set in
// .env (BAKONG_TOKEN), the shop asks Bakong whether the QR was paid and marks the order paid by itself.
const crypto = require('node:crypto');
const QRCode = require('qrcode');

const QR_TTL = 15 * 60 * 1000;               // a QR can be paid for 15 minutes; a fresh one is made after that
const ACCOUNT_RE = /^[a-z0-9._-]{2,40}@[a-z0-9]{2,20}$/i; // a Bakong account id, like shopname@aclb

const tlv = (tag, value) => `${tag}${String(value.length).padStart(2, '0')}${value}`;

// CRC-16/CCITT-FALSE (poly 0x1021, start 0xFFFF), as KHQR requires, in 4 upper-case hex digits.
function crc16(text) {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

// Characters a bank app shows safely: plain letters, digits and a few signs (EMV allows no more).
const plain = (s, max) => String(s || '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '').trim().slice(0, max);

// Riel for a dollar amount, rounded to the nearest 100៛ (the way it is shown in the shop and paid in bank apps).
const rielOf = (cents, rate) => Math.round((cents * rate) / 10000) * 100;

// `riel` set: the QR asks for that many riel; otherwise for `cents` in US dollars.
// Some banks (ACLEDA: khqr@aclb) share one Bakong ID between customers: then `accountInfo` (your account number) and
// `bank` say whose account it is, exactly as in the bank's own QR.
function buildKhqr({ accountId, accountInfo = '', bank = '', name, city = 'Phnom Penh', cents, riel = null, bill, now = Date.now(), ttl = QR_TTL }) {
  const info = plain(accountInfo, 32); const acq = plain(bank, 32);
  const body = [
    tlv('00', '01'),                                  // payload format
    tlv('01', '12'),                                  // dynamic: made for one payment
    tlv('29', tlv('00', accountId) + (info ? tlv('01', info) : '') + (acq ? tlv('02', acq) : '')), // individual Bakong account
    tlv('52', '5999'),                                // merchant category
    tlv('53', riel ? '116' : '840'),                  // riel or US dollars
    tlv('54', riel ? String(riel) : (cents / 100).toFixed(2)),
    tlv('58', 'KH'),
    tlv('59', plain(name, 25) || 'SELLING KH'),
    tlv('60', plain(city, 15) || 'Phnom Penh'),
    tlv('62', tlv('01', plain(bill, 25))),            // bill number: the order number
    tlv('99', tlv('00', String(now)) + tlv('01', String(now + ttl))), // made at / can be paid until
  ].join('');
  const withCrcTag = `${body}6304`;
  return withCrcTag + crc16(withCrcTag);
}

// When a Bakong token stops working (ms), read from the token itself (a JWT with an `exp` time). null if it cannot tell.
function tokenExpiry(token) {
  try {
    const part = String(token || '').trim().split('.')[1];
    const exp = part && JSON.parse(Buffer.from(part, 'base64url').toString('utf8')).exp;
    return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
  } catch { return null; }
}

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const qrSvg = (text) => QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#000000', light: '#ffffff' } });

// Asks Bakong whether a QR was paid. Never throws. Returns { paid: true, tx } / { paid: false } / { error }.
function createBakong({ token = '', apiBase = 'https://api-bakong.nbc.gov.kh', log = () => {} } = {}) {
  token = String(token || '').trim();
  const base = String(apiBase).replace(/\/$/, '');
  const clean = (m) => String(m || '').split(token || '\u0000').join('***');
  async function check(hash) {
    if (!token) return { error: 'No Bakong token.' };
    try {
      const res = await fetch(`${base}/v1/check_transaction_by_md5`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ md5: hash }), signal: AbortSignal.timeout(8000),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.responseCode === 0 && body.data) return { paid: true, tx: body.data };
      if (res.ok) return { paid: false };
      const error = clean(body.responseMessage || `Bakong answered ${res.status}`);
      log(`Bakong check failed: ${error}`);
      return { error, auth: res.status === 401 || res.status === 403 };
    } catch (err) {
      const error = clean(err.name === 'TimeoutError' ? 'Bakong did not answer in time.' : `Could not reach Bakong (${err.cause?.code || err.message})`);
      log(`Bakong check failed: ${error}`);
      return { error };
    }
  }
  return { configured: !!token, check };
}

module.exports = { tokenExpiry, rielOf, buildKhqr, crc16, md5, qrSvg, createBakong, QR_TTL, ACCOUNT_RE };
