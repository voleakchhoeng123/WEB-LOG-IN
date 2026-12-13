// Two-step login for admin accounts: a 6-digit code from a phone app (Google Authenticator, Microsoft Authenticator,
// Authy ...), standard TOTP (RFC 6238: SHA-1, 6 digits, 30 seconds). Plus 8 one-time recovery codes for a lost phone.
// Only the SHA-256 of a recovery code is stored. A code that was used once is refused the second time.
const crypto = require('node:crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;
const ISSUER = 'SELLING KH';

function base32(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  const clean = String(s || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) return null;
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

const newSecret = () => base32(crypto.randomBytes(20));
const stepOf = (ms = Date.now()) => Math.floor(ms / 1000 / STEP);

function codeAt(secret, step) {
  const key = unbase32(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}

// Checks a typed code against the current 30 seconds and one step either side (phone clocks drift).
// Returns the step it matched, or null. A step at or before `lastStep` was already used and is refused.
function verify(secret, typed, { now = Date.now(), lastStep = 0 } = {}) {
  const code = String(typed || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code) || !secret) return null;
  const s = stepOf(now);
  for (const st of [s, s - 1, s + 1]) {
    if (st <= (lastStep || 0)) continue;
    const want = Buffer.from(codeAt(secret, st));
    if (crypto.timingSafeEqual(want, Buffer.from(code))) return st;
  }
  return null;
}

// The address a phone app reads from the QR code.
const otpauthUrl = (secret, email) =>
  `otpauth://totp/${encodeURIComponent(`${ISSUER}:${email}`)}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=6&period=${STEP}`;

// Recovery codes look like "k7m2-x9qp-4hcw": easy to read aloud, no 0/o or 1/l mix-ups.
const RC = 'abcdefghjkmnpqrstuvwxyz23456789';
const hashCode = (c) => crypto.createHash('sha256').update(String(c).toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');
function newRecoveryCodes(n = 8) {
  return Array.from({ length: n }, () => {
    const bytes = crypto.randomBytes(12);
    const s = [...bytes].map((b) => RC[b % RC.length]).join('');
    return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
  });
}
const looksLikeRecovery = (typed) => /^[a-z0-9]{4}-?[a-z0-9]{4}-?[a-z0-9]{4}$/i.test(String(typed || '').trim());

// Spaces every 4 letters, so the secret can be typed by hand if the camera does not work.
const groupSecret = (s) => String(s).replace(/(.{4})/g, '$1 ').trim();

module.exports = { newSecret, codeAt, verify, stepOf, otpauthUrl, newRecoveryCodes, hashCode, looksLikeRecovery, groupSecret, base32, unbase32 };
