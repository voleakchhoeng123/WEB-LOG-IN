// Admin and customer access are separate: different sign-in doors, different menus, no crossing over.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db;
const pw = 'correct-horse-9';

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const hash = bcrypt.hashSync(pw, 4);
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(hash);
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('cust@shop.com', 'Cust', ?, 1, 0)").run(hash);
  db.prepare('INSERT INTO products (name, price_cents, stock, created_at) VALUES (?, ?, ?, ?)').run('Original', 500, 5, Date.now());
  db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate,
    ship_name, ship_phone, ship_province, ship_address, created_at) VALUES (2, 'pending', 'cod', 500, 150, 650, 4100, 'Cust', '012345678', 'Kampot', 'Street 1', 1)`).run();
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
  return { req, submit, csrf };
}
const asCustomer = async () => { const b = browser(); await b.submit('/login', null, { email: 'cust@shop.com', password: pw }); return b; };
const asAdmin = async () => { const b = browser(); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };

const ADMIN_GETS = ['/admin', '/admin/orders', '/admin/products', '/admin/products/new', '/admin/products/1/edit'];
const ADMIN_POSTS = [
  ['/admin/products', { name: 'Hack', price: '1', stock: '1' }],
  ['/admin/products/1', { name: 'Hacked', price: '1', stock: '999' }],
  ['/admin/products/1/stock', { stock: '999' }],
  ['/admin/orders/1/status', { status: 'cancelled' }],
  ['/admin/orders/1/delivery', { delivery_info: 'leaked' }],
];
const snapshot = () => JSON.stringify([
  db.prepare('SELECT * FROM products').all(), db.prepare('SELECT status, delivery_info FROM orders').all(),
  db.prepare('SELECT COUNT(*) AS n FROM stock_log').get(),
]);

test('guests are sent to the Log in page, and nothing changes', async () => {
  const before = snapshot();
  const g = browser();
  for (const p of ADMIN_GETS) {
    const r = await g.req(p);
    assert.equal(r.status, 302, p);
    assert.equal(r.location, '/login', p);
  }
  const token = g.csrf((await g.req('/login')).html); // a guest can hold a valid form token
  for (const [p, form] of ADMIN_POSTS) {
    const r = await g.req(p, { method: 'POST', form: { _csrf: token, ...form } });
    assert.equal(r.status, 302, p);
    assert.equal(r.location, '/login', p);
  }
  assert.equal(snapshot(), before);
});

test('customers are refused every admin page and action, and nothing changes', async () => {
  const before = snapshot();
  const c = await asCustomer();
  for (const p of ADMIN_GETS) assert.equal((await c.req(p)).status, 403, p);
  const token = c.csrf((await c.req('/shop')).html);
  for (const [p, form] of ADMIN_POSTS) {
    assert.equal((await c.req(p, { method: 'POST', form: { _csrf: token, ...form } })).status, 403, p);
  }
  assert.equal(snapshot(), before);
});

test('admins can open every admin page', async () => {
  const a = await asAdmin();
  for (const p of ADMIN_GETS) assert.equal((await a.req(p)).status, 200, p);
});

test('there is one Log in page: the old admin address leads to it, and it has no admin-only wording', async () => {
  const old = await browser().req('/admin/login');
  assert.equal(old.status, 302);
  assert.equal(old.location, '/login');
  const { html } = await browser().req('/login');
  assert.match(html, /<h1>Log in<\/h1>/);
  assert.match(html, /action="\/login"/);
  assert.doesNotMatch(html, /Admin sign-in|shop staff only/);
  assert.match(html, /Create an account/);
});

test('an admin logs in on the same page as customers and lands on the Dashboard', async () => {
  const b = browser();
  const r = await b.submit('/login', null, { email: 'boss@shop.com', password: pw });
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin');
  assert.equal((await b.req('/admin')).status, 200);
  // and a signed-in admin who opens the Log in page is sent on to the Dashboard
  assert.equal((await b.req('/login')).location, '/admin');
  assert.equal((await b.req('/admin/login')).location, '/admin');
});

test('the admin session is still admin-only: no cart, no checkout, no customer menu', async () => {
  const b = browser();
  await b.submit('/login', null, { email: 'boss@shop.com', password: pw });
  assert.equal((await b.req('/checkout')).location, '/admin'); // admins manage the shop, they do not buy
  assert.equal((await b.req('/orders')).location, '/admin');
  const menu = (await b.req('/shop')).html.match(/<nav class="bottom"[\s\S]*?<\/nav>/)[0];
  assert.doesNotMatch(menu, /href="\/cart"/);
});

test('a customer who logs in on the same page is a customer: no admin access', async () => {
  const b = browser();
  const r = await b.submit('/login', null, { email: 'cust@shop.com', password: pw });
  assert.equal(r.location, '/');
  assert.equal((await b.req('/admin')).status, 403);
  // the legacy address behaves the same way: it never turns a customer into an admin
  const legacy = await browser().submit('/login', '/admin/login', { email: 'cust@shop.com', password: pw });
  assert.equal(legacy.location, '/');
});

test('wrong passwords and unknown emails give the same answer for admins and customers', async () => {
  const answers = [
    await browser().submit('/login', null, { email: 'boss@shop.com', password: 'wrong-password-1' }),
    await browser().submit('/login', null, { email: 'cust@shop.com', password: 'wrong-password-1' }),
    await browser().submit('/login', null, { email: 'nobody@shop.com', password: pw }),
    await browser().submit('/login', '/admin/login', { email: 'boss@shop.com', password: 'wrong-password-1' }),
  ];
  for (const r of answers) {
    assert.equal(r.status, 401);
    assert.match(r.html, /Email or password is incorrect/);
    assert.doesNotMatch(r.html, /admin/i.source ? /This is an admin account/ : /x/); // nothing reveals who is an admin
  }
});

test('admins land on the dashboard; customers on the home page', async () => {
  const a = browser();
  assert.equal((await a.submit('/login', null, { email: 'boss@shop.com', password: pw })).location, '/admin');
  const c = browser();
  assert.equal((await c.submit('/login', null, { email: 'cust@shop.com', password: pw })).location, '/');
});

test('admins manage the shop but cannot place orders', async () => {
  const a = await asAdmin();
  const page = await a.req('/shop');
  for (const [m, p, form] of [['POST', '/cart/add', { product_id: '1', qty: '1' }], ['POST', '/cart/update', { product_id: '1', qty: '1' }],
    ['POST', '/checkout', { name: 'x' }], ['POST', '/orders/1/cancel', {}]]) {
    const r = await a.req(p, { method: m, form: { _csrf: a.csrf(page.html), ...form } });
    assert.equal(r.status, 302, p);
    assert.equal(r.location, '/admin', p);
  }
  assert.equal((await a.req('/checkout')).location, '/admin');
  assert.equal((await a.req('/orders')).location, '/admin');
  assert.match((await a.req('/admin')).html, /Admins manage the shop from the dashboard/);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id = 1').get().status, 'pending');
  assert.equal((await a.req('/orders/1')).status, 200); // but they can open any order to handle it
});

test('promoting a signed-in customer does not make them an admin until they log in again', async () => {
  db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('rising@shop.com', 'Rising', ?, 1)").run(bcrypt.hashSync(pw, 4));
  const b = browser();
  await b.submit('/login', null, { email: 'rising@shop.com', password: pw });
  assert.match((await b.req('/')).html, /Welcome, Rising/);
  db.prepare("UPDATE users SET is_admin = 1 WHERE email = 'rising@shop.com'").run();
  assert.equal((await b.req('/admin')).location, '/login'); // old customer session no longer counts
  assert.doesNotMatch((await b.req('/')).html, /Welcome, Rising/);
  assert.equal((await b.submit('/login', null, { email: 'rising@shop.com', password: pw })).location, '/admin');
});

test('taking admin rights away ends the admin session at once', async () => {
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('temp@shop.com', 'Temp', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  const b = browser();
  await b.submit('/login', null, { email: 'temp@shop.com', password: pw });
  assert.equal((await b.req('/admin')).status, 200);
  db.prepare("UPDATE users SET is_admin = 0 WHERE email = 'temp@shop.com'").run();
  assert.equal((await b.req('/admin')).location, '/login');
});

test('menus never mix', async () => {
  const menu = (h) => h.match(/<nav class="bottom"[\s\S]*?<\/nav>/)?.[0] || '';
  const a = await asAdmin();
  assert.doesNotMatch(menu((await a.req('/shop')).html), /href="\/cart"|href="\/orders"/);
  assert.match(menu((await a.req('/shop')).html), /href="\/admin\/products"/);
  const c = await asCustomer();
  assert.doesNotMatch(menu((await c.req('/shop')).html), /\/admin/);
  assert.doesNotMatch((await c.req('/')).html, /Open dashboard/);
});

test('the admin menu has no Shop entry (and never Cart, Home or Log in), on any admin or shop page', async () => {
  const menu = (h) => h.match(/<nav class="bottom"[\s\S]*?<\/nav>/)?.[0] || '';
  const a = await asAdmin();
  for (const p of ['/admin', '/admin/orders', '/admin/products', '/admin/categories', '/shop', '/', '/orders/1']) {
    const html = (await a.req(p)).html;
    const entries = [...menu(html).matchAll(/<span>([^<]+)<\/span>\s*<\/a>/g)].map((m) => m[1]);
    assert.deepEqual(entries, ['Dashboard', 'Orders', 'Products', 'Inventory', 'Customers', 'More'], p);
    assert.doesNotMatch(menu(html), /href="\/shop"|href="\/cart"|href="\/login"/, p);
  }
  // customers still get their Shop entry
  const c = await asCustomer();
  assert.match(menu((await c.req('/shop')).html), /href="\/shop"/);
});
