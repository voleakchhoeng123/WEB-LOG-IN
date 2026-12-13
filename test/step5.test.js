// Step 5: two-step login for admins, nightly backups with a locked copy in Telegram, and shop-health messages.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const twofa = require('../src/twofa');
const { lock, unlock } = require('../src/backup');

const pw = 'correct-horse-9';
const PASS = 'four random words here';
let fake, calls, server, base, db, notifier, health, backups, dir;

before(async () => {
  calls = [];
  fake = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      calls.push({ method: req.url.split('/').pop(), body, text: req.url.endsWith('sendMessage') ? JSON.parse(body.toString() || '{}').text : '' });
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, result: {} }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skh-backups-'));
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false,
    telegram: { token: '123:token', chatId: '-100', apiBase: `http://127.0.0.1:${fake.address().port}` },
    backup: { dir, keep: 3, passphrase: PASS, hour: 3 } });
  ({ notifier, health, backups } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { notifier.stop(); health.stopped(); server.close(); fake.close(); fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(async () => {
  await notifier.idle(); calls.length = 0;
  db.exec("DELETE FROM activity_log; DELETE FROM sessions; DELETE FROM users; DELETE FROM settings;");
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
});

function browser() {
  const jar = new Map([['lang', 'en']]);
  async function req(p, { method = 'GET', form } = {}) {
    const res = await fetch(base + p, { method, redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form && new URLSearchParams(form) });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return { status: res.status, location: res.headers.get('location'), html: await res.text() };
  }
  const submit = async (getPath, postPath, fields) => {
    const page = await req(getPath);
    return req(postPath || getPath, { method: 'POST', form: { _csrf: page.html.match(/name="_csrf" value="([^"]+)"/)?.[1], ...fields } });
  };
  return { req, submit };
}
const login = async (email = 'boss@shop.com') => { const b = browser(); b.first = await b.submit('/login', null, { email, password: pw }); return b; };
const userRow = (email = 'boss@shop.com') => db.prepare('SELECT * FROM users WHERE email = ?').get(email);
const codeNow = (secret, offset = 0) => twofa.codeAt(secret, twofa.stepOf() + offset);

// Turns two-step login on for a signed-in browser; returns { secret, codes }.
async function turnOn(b) {
  const setup = await b.submit('/admin/my-account', '/admin/my-account/2fa/start', {});
  const secret = setup.html.match(/<code class="code-txt">([A-Z2-7 ]+)<\/code>/)[1].replace(/ /g, '');
  const done = await b.submit('/admin/my-account', '/admin/my-account/2fa/confirm', { code: codeNow(secret), current: pw });
  assert.equal(done.status, 200);
  const codes = [...done.html.matchAll(/<li><code>([a-z0-9-]{14})<\/code><\/li>/g)].map((m) => m[1]);
  return { secret, codes };
}

// ---------------------------------------------------------------- two-step login
test('the code maths matches the standard (RFC 6238 test values)', () => {
  const secret = twofa.base32(Buffer.from('12345678901234567890'));
  assert.equal(twofa.codeAt(secret, 1), '287082');
  assert.equal(twofa.codeAt(secret, Math.floor(1111111109 / 30)), '081804');
  assert.equal(twofa.codeAt(secret, Math.floor(2000000000 / 30)), '279037');
});

test('setting up: a QR code and key are shown; a wrong code or password changes nothing; then 8 recovery codes', async () => {
  const b = await login();
  assert.match((await b.req('/admin/my-account')).html, /Set up two-step login/);
  const setup = await b.submit('/admin/my-account', '/admin/my-account/2fa/start', {});
  assert.match(setup.html, /<svg/);
  const secret = setup.html.match(/<code class="code-txt">([A-Z2-7 ]+)<\/code>/)[1].replace(/ /g, '');
  assert.equal(secret.length, 32);
  assert.equal(userRow().totp_on_at, null); // nothing saved until the first code is right
  const wrong = await b.submit('/admin/my-account', '/admin/my-account/2fa/confirm', { code: '000000', current: pw });
  assert.equal(wrong.status, 400); assert.match(wrong.html, /code is not right/);
  const badPw = await b.submit('/admin/my-account', '/admin/my-account/2fa/confirm', { code: codeNow(secret), current: 'nope-nope' });
  assert.equal(badPw.status, 400); assert.match(badPw.html, /current password is not correct/);
  assert.equal(userRow().totp_on_at, null);
  const ok = await b.submit('/admin/my-account', '/admin/my-account/2fa/confirm', { code: codeNow(secret, 1) /* next step: the one above may be used */, current: pw });
  assert.equal(ok.status, 200);
  assert.equal([...ok.html.matchAll(/<li><code>[a-z0-9-]{14}<\/code><\/li>/g)].length, 8);
  const u = userRow();
  assert.ok(u.totp_on_at); assert.equal(u.totp_secret, secret);
  assert.doesNotMatch(u.totp_recovery, /[a-z0-9]{4}-[a-z0-9]{4}/); // only hashes are stored
  assert.match((await b.req('/admin/activity')).html, /Turned on two-step login for boss@shop\.com/);
});

test('logging in with two-step login: password, then the code; nothing opens in between; a code works once', async () => {
  const { secret } = await turnOn(await login());
  db.prepare('UPDATE users SET totp_last_step = 0 WHERE email = ?').run('boss@shop.com');
  const b = await login();
  assert.equal(b.first.location, '/login/code');
  assert.equal((await b.req('/admin')).status, 302); // not signed in yet
  assert.match((await b.req('/login/code')).html, /Enter your login code/);
  const wrong = await b.submit('/login/code', null, { code: '123456' === codeNow(secret) ? '654321' : '123456' });
  assert.equal(wrong.status, 401);
  const code = codeNow(secret);
  const ok = await b.submit('/login/code', null, { code });
  assert.equal(ok.location, '/admin');
  assert.equal((await b.req('/admin')).status, 200);
  // the same code a second time (someone who saw it) is refused
  const again = await login();
  assert.equal((await again.submit('/login/code', null, { code })).status, 401);
});

test('five wrong codes send you back to the password; the code step expires', async () => {
  await turnOn(await login());
  const b = await login();
  for (let i = 0; i < 4; i++) assert.equal((await b.submit('/login/code', null, { code: '000001' })).status, 401);
  const fifth = await b.submit('/login/code', null, { code: '000001' });
  assert.equal(fifth.location, '/login');
  assert.equal((await b.req('/login/code')).location, '/login');
  // going straight to the code page without a password does nothing
  assert.equal((await browser().req('/login/code')).location, '/login');
});

test('a recovery code works once, is written in the Activity Logs, and the count goes down', async () => {
  const { codes } = await turnOn(await login());
  const b = await login();
  const ok = await b.submit('/login/code', null, { code: codes[0].toUpperCase() });
  assert.equal(ok.location, '/admin');
  assert.match((await b.req('/admin/my-account')).html, /Recovery codes left: 7 of 8/);
  assert.match((await b.req('/admin/activity')).html, /Signed in with a recovery code/);
  const c = await login();
  assert.equal((await c.submit('/login/code', null, { code: codes[0] })).status, 401);
});

test('new recovery codes and turning it off both need the password', async () => {
  const b = await login();
  const { secret, codes } = await turnOn(b);
  assert.equal((await b.submit('/admin/my-account', '/admin/my-account/2fa/codes', { current: 'wrong-pass' })).status, 400);
  const fresh = await b.submit('/admin/my-account', '/admin/my-account/2fa/codes', { current: pw });
  const newCodes = [...fresh.html.matchAll(/<li><code>([a-z0-9-]{14})<\/code><\/li>/g)].map((m) => m[1]);
  assert.equal(newCodes.length, 8);
  const c = await login();
  assert.equal((await c.submit('/login/code', null, { code: codes[1] })).status, 401); // the old ones no longer work
  assert.equal((await b.submit('/admin/my-account', '/admin/my-account/2fa/off', { current: 'wrong-pass' })).status, 400);
  assert.ok(userRow().totp_on_at);
  await b.submit('/admin/my-account', '/admin/my-account/2fa/off', { current: pw });
  assert.equal(userRow().totp_on_at, null); assert.equal(userRow().totp_secret, null);
  assert.equal((await login()).first.location, '/admin'); // only the password again
  assert.ok(secret);
});

test('an Owner can turn off a staff member\'s login code; a staff member cannot do it for others', async () => {
  db.prepare(`INSERT INTO users (email, name, password_hash, created_at, is_admin, staff_role) VALUES ('sup@shop.com', 'Sup', ?, 1, 1, 'support')`).run(bcrypt.hashSync(pw, 4));
  const staff = await login('sup@shop.com');
  await turnOn(staff); // every staff member can protect their own account
  const sid = userRow('sup@shop.com').id;
  const owner = await login();
  assert.match((await owner.req('/admin/staff')).html, /🔒 Login code/);
  assert.match((await owner.req(`/admin/staff/${sid}`)).html, /Turn off their login code/);
  await owner.submit(`/admin/staff/${sid}`, `/admin/staff/${sid}/2fa-off`, {});
  assert.equal(userRow('sup@shop.com').totp_on_at, null);
  // support staff cannot reach the staff pages
  const s2 = await login('sup@shop.com');
  const bossId = userRow().id;
  assert.equal((await s2.submit('/admin/my-account', `/admin/staff/${bossId}/2fa-off`, {})).status, 403);
});

test('customers never get the code step', async () => {
  const b = browser();
  await b.submit('/register', null, { name: 'Sok', email: 'sok@gmail.com', password: pw, confirm: pw });
  db.prepare("UPDATE users SET totp_on_at = 1, totp_secret = 'AAAA' WHERE email = 'sok@gmail.com'").run(); // even if set by hand
  const c = await login('sok@gmail.com');
  assert.equal(c.first.location, '/');
});

// ---------------------------------------------------------------- backups
test('locking and unlocking a backup: right passphrase gives the same bytes, a wrong one never gives a file', () => {
  const data = Buffer.from('SQLite format 3\0 pretend database '.repeat(100));
  const locked = lock(data, PASS);
  assert.ok(!locked.includes(Buffer.from('pretend database')));
  assert.deepEqual(unlock(locked, PASS), data);
  assert.throws(() => unlock(locked, 'wrong passphrase!!'), /Wrong passphrase/);
  assert.throws(() => unlock(Buffer.from('hello'), PASS), /not a SELLING KH backup/);
});

test('a backup is saved in the folder and a locked copy goes to Telegram; it unlocks into a working database', async () => {
  db.prepare("INSERT INTO users (email, name, created_at) VALUES ('c1@gmail.com', 'C1', 1)").run();
  const r = await backups.runNow('test');
  assert.ok(r.ok); assert.ok(fs.existsSync(r.file)); assert.equal(r.users, 2);
  assert.equal((fs.statSync(r.file).mode & 0o777), 0o600);
  assert.ok(r.sent.ok);
  const doc = calls.find((c) => c.method === 'sendDocument');
  assert.ok(doc);
  // pull the file out of the multipart body and unlock it
  const start = doc.body.indexOf(Buffer.from('SKHB1'));
  const end = doc.body.lastIndexOf(Buffer.from('\r\n--'));
  const out = path.join(dir, 'restored.db');
  fs.writeFileSync(out, unlock(doc.body.subarray(start, end), PASS));
  const copy = openDb(out);
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
  copy.close(); fs.unlinkSync(out);
  assert.match(doc.body.toString('latin1'), /SELLING KH backup \(test\)/);
});

test('only the newest copies are kept, and the nightly job runs once a day after the hour', async () => {
  for (let i = 0; i < 4; i++) await backups.runNow('test');
  assert.equal(fs.readdirSync(dir).filter((f) => /^app-.*\.db$/.test(f)).length, 3);
  const kh = (h) => { const d = new Date(Date.now() + 7 * 3600 * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h) - 7 * 3600 * 1000; };
  db.prepare("DELETE FROM settings WHERE key = 'backup.last_day'").run();
  assert.equal(await backups.tick(kh(2)), null); // before 3 AM
  assert.ok((await backups.tick(kh(3))).ok);
  assert.equal(await backups.tick(kh(4)), null); // already done today
});

test('the Backups page is for Owners only, shows the state, and can back up now', async () => {
  db.prepare(`INSERT INTO users (email, name, password_hash, created_at, is_admin, staff_role) VALUES ('man@shop.com', 'Man', ?, 1, 1, 'manager')`).run(bcrypt.hashSync(pw, 4));
  const m = await login('man@shop.com');
  assert.equal((await m.req('/admin/backups')).status, 403);
  assert.doesNotMatch((await m.req('/admin/more')).html, /href="\/admin\/backups"/);
  const o = await login();
  assert.match((await o.req('/admin/more')).html, /href="\/admin\/backups"/);
  const page = (await o.req('/admin/backups')).html;
  assert.match(page, /Locked copy in Telegram/);
  assert.doesNotMatch(page, new RegExp(PASS)); // the passphrase is never shown
  calls.length = 0;
  const r = await o.submit('/admin/backups', '/admin/backups/run', {});
  assert.equal(r.status, 302);
  assert.ok(calls.some((c) => c.method === 'sendDocument'));
  assert.match((await o.req('/admin/backups')).html, /Last sent/);
});

// ---------------------------------------------------------------- shop health
test('on start: a crash is reported with how long the shop was down; a clean restart is reported as a restart', async () => {
  const now = Date.now();
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('app.heartbeat', ?, 1)").run(String(now - 12 * 60000));
  const crash = await health.started(now);
  assert.match(crash, /was down and is back/); assert.match(crash, /down about 12 min/);
  health.stopped();
  const restart = await health.started(Date.now() + 3 * 60000);
  assert.match(restart, /running again/); assert.match(restart, /restarted/);
  // switched off on the Notifications page: nothing is sent
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('notify.health', '0', 1) ON CONFLICT(key) DO UPDATE SET value = '0'").run();
  assert.equal(await health.started(), null);
});

test('errors are reported at most once every 15 minutes, with a count, and never with form data', async () => {
  const t0 = Date.now() + 60 * 60000; // after any earlier test's error
  const first = await health.error(new Error('database is locked\nSELECT * FROM users WHERE email = x'), 'POST /checkout', t0);
  assert.match(first, /Error on SELLING KH/); assert.match(first, /database is locked/); assert.doesNotMatch(first, /SELECT/);
  assert.equal(await health.error(new Error('again'), 'GET /shop', t0 + 60000), null);
  assert.equal(await health.error(new Error('again'), 'GET /shop', t0 + 120000), null);
  const later = await health.error(new Error('third'), 'GET /shop', t0 + 16 * 60000);
  assert.match(later, /\+2 more errors/);
});

test('the step 5 pages are in Khmer', async () => {
  const b = await login();
  await b.req('/lang/km');
  assert.match((await b.req('/admin/my-account')).html, /ការចូលពីរជំហាន/);
  assert.match((await b.req('/admin/backups')).html, /ការបម្រុងទុក/);
  assert.match((await b.req('/admin/notifications')).html, /សុខភាពហាង/);
});
