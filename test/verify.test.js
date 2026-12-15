// Email confirmation for new customers.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const pw = 'correct-horse-9';
let server, base, db;
const mails = [];

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, baseUrl: 'http://shop.test',
    mailer: { mode: 'gmail', async send(m) { mails.push(m); } } });
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, active, created_at) VALUES ('Code pack', 500, 5, 1, 'link', 'count', 1, 1)").run();
});
after(() => server.close());

function browser() {
  const jar = new Map([['lang', 'en']]);
  async function req(p, { method = 'GET', form } = {}) {
    const res = await fetch(base + p, { method, redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form ? new URLSearchParams(form) : undefined });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return { status: res.status, location: res.headers.get('location'), html: await res.text() };
  }
  const submit = async (getPath, postPath, fields) => {
    const page = await req(getPath);
    return req(postPath || getPath, { method: 'POST', form: { _csrf: page.html.match(/name="_csrf" value="([^"]+)"/)?.[1], ...fields } });
  };
  return { req, submit };
}
const signUp = async (email) => { const b = browser(); await b.submit('/register', null, { name: 'Dara', email, password: pw, confirm: pw }); return b; };
const linkIn = (m) => m.text.match(/http:\/\/shop\.test(\/verify\/[A-Za-z0-9_-]{43})/)[1];

test('a new customer gets a link; checkout and top-ups wait for it; the link confirms the email', async () => {
  mails.length = 0;
  const b = await signUp('new1@gmail.com');
  assert.equal(mails.length, 1); assert.equal(mails[0].to, 'new1@gmail.com'); assert.match(mails[0].subject, /Confirm your email/);
  const home = (await b.req('/')).html;
  assert.match(home, /class="verify-bar"/);                                  // reminder on every page
  assert.equal((await b.req('/shop')).status, 200);                         // browsing is fine
  await b.submit('/shop', '/cart/add', { product_id: '1', qty: '1' });
  const co = await b.req('/checkout');
  assert.equal(co.status, 302); assert.equal(co.location, '/verify?next=%2Fcheckout');
  const top = await b.submit('/wallet', '/wallet/topup', { amount: '5', method: 'manual', reference: '@dara' });
  assert.equal(top.location, '/verify?next=%2Fwallet');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM topup_requests').get().n, 0);
  // open the link
  const r = await b.req(linkIn(mails[0]));
  assert.equal(r.location, '/account');
  assert.ok(db.prepare("SELECT email_verified_at FROM users WHERE email = 'new1@gmail.com'").get().email_verified_at);
  assert.equal((await b.req('/checkout')).status, 200);
  assert.doesNotMatch((await b.req('/')).html, /class="verify-bar"/);
  // a used link does nothing more
  assert.equal((await b.req(linkIn(mails[0]))).location, '/verify'); // already used: just shows the (now finished) confirm step
});

test('send again waits a minute; a mistyped address can be fixed and gets a new link; the old link stops working', async () => {
  mails.length = 0;
  const b = await signUp('typo@gmial.com');
  const again = await b.submit('/verify', '/verify/resend', {});
  assert.equal(again.location, '/verify');
  assert.equal(mails.length, 1, 'not sent twice within a minute');
  db.prepare('UPDATE email_checks SET sent_at = 0').run();
  await b.submit('/verify', '/verify/email', { email: 'fixed@gmail.com' });
  assert.equal(mails.length, 2); assert.equal(mails[1].to, 'fixed@gmail.com');
  assert.ok(db.prepare("SELECT 1 FROM users WHERE email = 'fixed@gmail.com'").get());
  const old = await b.req(linkIn(mails[0]));
  assert.equal(old.location, '/verify');                                    // the first link no longer works
  assert.equal((await b.req(linkIn(mails[1]))).location, '/account');
});

test('an address already used by someone else cannot be taken; confirmed accounts cannot change it here', async () => {
  mails.length = 0;
  const b = await signUp('third@gmail.com');
  db.prepare('UPDATE email_checks SET sent_at = 0').run();
  const r = await b.submit('/verify', '/verify/email', { email: 'fixed@gmail.com' });
  assert.equal(r.status, 400); assert.match(r.html, /already exists/);
  await b.req(linkIn(mails[0]));
  const after = await b.submit('/account', '/verify/email', { email: 'other@gmail.com' });
  assert.equal(after.location, '/account');
  assert.ok(db.prepare("SELECT 1 FROM users WHERE email = 'third@gmail.com'").get());
});

test('accounts made before confirmation existed count as confirmed (nobody is locked out)', () => {
  const file = require('node:path').join(require('node:os').tmpdir(), `verify-${process.pid}-${Date.now()}.db`);
  const first = openDb(file);                                            // a shop from before this feature:
  first.exec('ALTER TABLE users DROP COLUMN email_verified_at');         // no such column yet,
  first.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('old@gmail.com', 'Old', 'x', 123)").run(); // one customer
  first.close();
  const again = openDb(file);                                            // the upgrade runs on the next start
  assert.equal(again.prepare("SELECT email_verified_at FROM users WHERE email = 'old@gmail.com'").get().email_verified_at, 123);
  again.close();
  for (const f of [file, `${file}-wal`, `${file}-shm`]) require('node:fs').rmSync(f, { force: true });
});
