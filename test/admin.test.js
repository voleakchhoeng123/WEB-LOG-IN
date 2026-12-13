// Default admin account and the dashboard.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const { ensureDefaultAdmin, DEFAULT_EMAIL, DEFAULT_PASSWORD } = require('../src/admin');

let server, base, db;
before(async () => {
  db = openDb(':memory:');
  assert.equal(ensureDefaultAdmin(db), 'created'); // the same call server.js makes on start-up
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function browser() {
  const jar = new Map();
  async function req(p, { method = 'GET', form } = {}) {
    const res = await fetch(base + p, { method, redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form && new URLSearchParams(form) });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return { status: res.status, location: res.headers.get('location'), html: await res.text() };
  }
  const csrf = (h) => h.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const submit = async (getPath, postPath, fields) => {
    const page = await req(getPath);
    return req(postPath || getPath, { method: 'POST', form: { _csrf: csrf(page.html), ...fields } });
  };
  return { req, submit };
}

test('the default admin can log in and lands on the dashboard', async () => {
  const b = browser();
  const r = await b.submit('/login', null, { email: DEFAULT_EMAIL, password: DEFAULT_PASSWORD });
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin');
  const dash = await b.req('/admin');
  assert.equal(dash.status, 200);
  assert.match(dash.html, /<h1>Dashboard<\/h1>/);
  assert.match(dash.html, /Average order/);
  assert.match((await b.req('/admin/products')).html, /Add product/);
});

test('wrong password for the admin is refused', async () => {
  const r = await browser().submit('/login', null, { email: DEFAULT_EMAIL, password: 'not-the-password' });
  assert.equal(r.status, 401);
});

test('a normal customer goes home after login and cannot open the dashboard', async () => {
  await browser().submit('/register', null, { name: 'Cust', email: 'cust@gmail.com', password: 'correct-horse-9', confirm: 'correct-horse-9' });
  const b = browser(); // a fresh browser, as if returning later
  const login = await b.submit('/login', null, { email: 'cust@gmail.com', password: 'correct-horse-9' });
  assert.equal(login.location, '/');
  assert.equal((await b.req('/admin')).status, 403);
});

test('dashboard counts orders, sales and low stock', async () => {
  db.prepare('INSERT INTO products (name, price_cents, stock, created_at) VALUES (?, ?, ?, ?)').run('Nearly Gone', 500, 2, Date.now());
  const cust = db.prepare('SELECT id FROM users WHERE email = ?').get('cust@gmail.com').id;
  const ins = db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate,
    ship_name, ship_phone, ship_province, ship_address, note, created_at) VALUES (?, ?, 'cod', ?, 150, ?, 4100, 'Dara', '012345678', 'Kampot', 'Street 1', '', ?)`);
  ins.run(cust, 'paid', 1000, 1150, Date.now());
  ins.run(cust, 'pending', 2000, 2150, Date.now());
  ins.run(cust, 'cancelled', 9000, 9150, Date.now());
  const b = browser();
  await b.submit('/login', null, { email: DEFAULT_EMAIL, password: DEFAULT_PASSWORD });
  const { html } = await b.req('/admin');
  assert.match(html, /<span class="stat-n">1<\/span><span class="stat-l">Orders<\/span>\s*<span class="stat-s">1 cancelled<\/span>/); // only the paid order is an order that counts
  assert.match(html, /<span class="count-pill hot">1<\/span>/); // one order waiting for payment
  assert.match(html, /\$11\.50<\/span><span class="stat-l">Sales/); // only the paid order counts
  assert.match(html, /Nearly Gone/);
});

// ---- ensureDefaultAdmin rules ----
test('on a live https site no default admin is made without a real password', () => {
  const d = openDb(':memory:');
  assert.equal(ensureDefaultAdmin(d, { live: true }), 'skipped-live');
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  assert.equal(ensureDefaultAdmin(d, { live: true, email: 'Owner@Shop.com', password: 'a-long-secret-1' }), 'created');
  const u = d.prepare('SELECT * FROM users').get();
  assert.equal(u.email, 'owner@shop.com');
  assert.equal(u.is_admin, 1);
  assert.notEqual(u.password_hash, 'a-long-secret-1');
});

test('weak or oversized ADMIN_PASSWORD is rejected', () => {
  const d = openDb(':memory:');
  assert.equal(ensureDefaultAdmin(d, { password: 'short' }), 'bad-password');
  assert.equal(ensureDefaultAdmin(d, { password: 'x'.repeat(80) }), 'bad-password');
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
});

test('an existing non-admin account with that email is never promoted', () => {
  const d = openDb(':memory:');
  d.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('admin@shop.local', 'Someone', 'x', 1)").run();
  assert.equal(ensureDefaultAdmin(d), 'exists-not-admin');
  assert.equal(d.prepare('SELECT is_admin FROM users').get().is_admin, 0);
});

test('changing ADMIN_PASSWORD updates the login and ends old sessions; same password does nothing', () => {
  const d = openDb(':memory:');
  assert.equal(ensureDefaultAdmin(d, { password: 'first-password-1' }), 'created');
  const id = d.prepare('SELECT id FROM users').get().id;
  d.prepare('INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?)').run('s1', JSON.stringify({ userId: id }), Date.now() + 1e6);
  assert.equal(ensureDefaultAdmin(d, { password: 'first-password-1' }), 'ok');
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1);
  assert.equal(ensureDefaultAdmin(d, { password: 'second-password-2' }), 'password-updated');
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
});

test('restarting with the default does not reset a changed password', () => {
  const d = openDb(':memory:');
  ensureDefaultAdmin(d);
  const before = d.prepare('SELECT password_hash FROM users').get().password_hash;
  assert.equal(ensureDefaultAdmin(d), 'ok');
  assert.equal(d.prepare('SELECT password_hash FROM users').get().password_hash, before);
});
