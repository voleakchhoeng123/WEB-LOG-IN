// Backups. Every night the shop copies its database into ./backups (the newest 14 are kept) and, when
// BACKUP_PASSPHRASE is set in .env, sends a locked (encrypted) copy to the shop's Telegram chat, so a copy
// survives even if the computer or server is lost.
//
// The locked file is: "SKHB1" + salt (16) + iv (12) + tag (16) + AES-256-GCM(gzip(database)), with the key made from
// the passphrase by scrypt. Without the passphrase it cannot be opened; with a wrong one, opening fails (it never
// gives a damaged database). Unlock it with: npm run restore-backup -- <file> [out.db]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const MAGIC = Buffer.from('SKHB1');
const TELEGRAM_MAX = 49 * 1024 * 1024; // bots may send files up to 50 MB
const KH = 7 * 3600 * 1000;
const dayOf = (ms) => new Date(ms + KH).toISOString().slice(0, 10);
const keyFor = (passphrase, salt) => crypto.scryptSync(String(passphrase), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

function lock(data, passphrase) {
  const salt = crypto.randomBytes(16); const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(passphrase, salt), iv);
  const body = Buffer.concat([cipher.update(zlib.gzipSync(data, { level: 9 })), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}
function unlock(file, passphrase) {
  if (file.length < 49 || !file.subarray(0, 5).equals(MAGIC)) throw new Error('This is not a SELLING KH backup file.');
  const salt = file.subarray(5, 21); const iv = file.subarray(21, 33); const tag = file.subarray(33, 49);
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyFor(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  try { return zlib.gunzipSync(Buffer.concat([decipher.update(file.subarray(49)), decipher.final()])); } catch { throw new Error('Wrong passphrase, or the file is damaged.'); }
}

// A consistent copy of the live database (works while the shop is running), checked before it is trusted.
function snapshot(db, dir, keep = 14) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:T.]/g, '-').slice(0, 23);
  const file = path.join(dir, `app-${stamp}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  fs.chmodSync(file, 0o600);
  const { DatabaseSync } = require('node:sqlite');
  const copy = new DatabaseSync(file, { readOnly: true });
  const users = copy.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const orders = copy.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
  copy.close();
  const old = fs.readdirSync(dir).filter((f) => /^app-.*\.db$/.test(f)).sort().slice(0, -Math.max(1, keep));
  for (const f of old) fs.unlinkSync(path.join(dir, f));
  return { file, users, orders, size: fs.statSync(file).size, removed: old.length };
}

async function sendDocument({ token, chatId, apiBase = 'https://api.telegram.org' }, name, data, caption) {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('caption', caption);
  form.append('document', new Blob([data], { type: 'application/octet-stream' }), name);
  try {
    const res = await fetch(`${String(apiBase).replace(/\/$/, '')}/bot${token}/sendDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(120000) });
    const body = await res.json().catch(() => ({}));
    return res.ok && body.ok ? { ok: true } : { ok: false, error: String(body.description || `Telegram answered ${res.status}`).split(token).join('***') };
  } catch (err) {
    return { ok: false, error: err.name === 'TimeoutError' ? 'Telegram did not answer in time.' : `Could not reach Telegram (${err.cause?.code || err.message})` };
  }
}

// The nightly job, and "Back up now" on the Backups page. Status is kept in the settings table.
function createBackups({ db, dir, keep = 14, passphrase = '', telegram = {}, hour = 3, log = () => {} }) {
  const get = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
  const put = (k, v) => db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(k, String(v), Date.now());
  const telegramReady = !!(telegram.token && telegram.chatId);
  const offsite = telegramReady && String(passphrase).length >= 12;
  let running = null;

  async function runNow(reason = 'nightly') {
    if (running) return running;
    running = (async () => {
      const now = Date.now();
      let snap;
      try { snap = snapshot(db, dir, keep); } catch (err) {
        put('backup.last_error', `Could not make the copy: ${err.message}`); log(`Backup failed: ${err.message}`);
        return { ok: false, error: err.message };
      }
      put('backup.last_at', now); put('backup.last_file', path.basename(snap.file)); put('backup.last_day', dayOf(now));
      let sent = null;
      if (offsite) {
        const locked = lock(fs.readFileSync(snap.file), passphrase);
        if (locked.length > TELEGRAM_MAX) sent = { ok: false, error: 'The backup is bigger than Telegram allows (50 MB). Copy the backups folder another way.' };
        else {
          const name = `${path.basename(snap.file)}.locked`;
          sent = await sendDocument(telegram, name, locked, `🗄 SELLING KH backup (${reason})\n${dayOf(now)} · ${snap.users} users · ${snap.orders} orders\nLocked with BACKUP_PASSPHRASE. Unlock: npm run restore-backup -- ${name}`);
        }
        if (sent.ok) put('backup.offsite_at', now);
      }
      put('backup.last_error', sent && !sent.ok ? `Saved on this computer, but not sent to Telegram: ${sent.error}` : '');
      if (sent && !sent.ok) log(`Backup not sent to Telegram: ${sent.error}`);
      return { ok: true, ...snap, sent };
    })();
    try { return await running; } finally { running = null; }
  }
  // Called every minute: once a day, at the chosen hour (Cambodia time) or the first minute after it.
  async function tick(now = Date.now()) {
    if (new Date(now + KH).getUTCHours() < hour || get('backup.last_day') === dayOf(now)) return null;
    return runNow('nightly');
  }
  const status = () => {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /^app-.*\.db$/.test(f)).sort().reverse(); } catch { /* none yet */ }
    return { lastAt: Number(get('backup.last_at')) || null, lastFile: get('backup.last_file') || '', offsiteAt: Number(get('backup.offsite_at')) || null,
      error: get('backup.last_error') || '', files: files.length, newest: files[0] || '', dir, keep, hour, offsite, telegramReady,
      passphraseSet: !!passphrase, passphraseShort: !!passphrase && String(passphrase).length < 12 };
  };
  return { runNow, tick, status };
}

module.exports = { createBackups, snapshot, lock, unlock, sendDocument, dayOf };
