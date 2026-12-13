// Digital products: checkout without shipping, delivery codes, and the sample-data script.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const servers = [];
async function start(payments) {
  const db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, khrRate: 4100,
    deliveryPhnomPenh: 150, deliveryProvince: 300, payments });
  const server = await new Promise((r) => { const s = built.app.listen(0, '127.0.0.1', () => r(s)); });
  servers.push(server);
  return { db, base: `http://127.0.0.1:${server.address().port}` };
}
after(() => servers.forEach((s) => s.close()));

function browser(base, lang = 'en') {
  const jar = new Map([['lang', lang]]);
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

const pw = 'correct-horse-9';
let n = 0;
const customer = async (ctx, lang) => {
  const b = browser(ctx.base, lang);
  await b.submit('/register', null, { name: `Buyer ${++n}`, email: `d${n}@gmail.com`, password: pw, confirm: pw });
  return b;
};
const admin = async (ctx) => {
  const email = `admin${++n}@shop.com`;
  ctx.db.prepare('INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES (?, ?, ?, ?, 1)')
    .run(email, 'Boss', require('bcryptjs').hashSync(pw, 4), Date.now());
  const b = browser(ctx.base);
  await b.submit('/login', null, { email, password: pw });
  return b;
};
const addProduct = (db, name, cents, stock, digital) =>
  Number(db.prepare('INSERT INTO products (name, price_cents, stock, is_digital, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(name, cents, stock, digital ? 1 : 0, Date.now()).lastInsertRowid);
const lastOrder = (db) => db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 1').get();

const digitalForm = { name: 'Sok Dara', phone: '012 345 678', contact: '@sokdara', note: 'Game ID 12345 (1234)' };

test('digital checkout: no address or province, no delivery fee, no cash on delivery', async () => {
  const ctx = await start({ aba: 'ABA 000 111 222 - Demo' });
  const id = addProduct(ctx.db, 'Diamonds', 150, 10, true);
  const b = await customer(ctx);
  await b.submit('/shop', '/cart/add', { product_id: id, qty: 2 });

  const page = (await b.req('/checkout')).html;
  assert.doesNotMatch(page, /name="address"/);
  assert.doesNotMatch(page, /name="province"/);
  assert.match(page, /name="contact"/);
  assert.match(page, /value="aba"/);
  assert.doesNotMatch(page, /value="cod"/);
  assert.match(page, /Digital: no delivery fee/);

  // cash on delivery is refused, and so is a missing contact
  assert.equal((await b.submit('/checkout', null, { ...digitalForm, payment: 'cod' })).status, 400);
  const noContact = await b.submit('/checkout', null, { ...digitalForm, contact: '', payment: 'aba' });
  assert.equal(noContact.status, 400);
  assert.match(noContact.html, /Telegram username or email/);
  assert.equal(ctx.db.prepare('SELECT stock FROM products WHERE id = ?').get(id).stock, 10);

  const ok = await b.submit('/checkout', null, { ...digitalForm, payment: 'aba' });
  assert.equal(ok.status, 302);
  const o = lastOrder(ctx.db);
  assert.equal(o.is_digital, 1);
  assert.equal(o.delivery_cents, 0);
  assert.equal(o.total_cents, 300);
  assert.equal(o.contact, '@sokdara');
  assert.equal(o.ship_address, '');
  const view = (await b.req(ok.location)).html;
  assert.match(view, /Send to/);
  assert.match(view, /@sokdara/);
  assert.match(view, /ABA 000 111 222 - Demo/);
  assert.doesNotMatch(view, /Deliver to/);
  assert.match(view, /Your code or link will appear here once your order is paid/);
});

test('with no online payment set up, digital orders use bank transfer, never cash on delivery', async () => {
  const ctx = await start({});
  const id = addProduct(ctx.db, 'Key', 1000, 5, true);
  const b = await customer(ctx);
  await b.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const page = (await b.req('/checkout')).html;
  assert.match(page, /value="manual"/);
  assert.doesNotMatch(page, /value="cod"/);
  const ok = await b.submit('/checkout', null, { ...digitalForm, payment: 'manual' });
  assert.equal(ok.status, 302);
  assert.match((await b.req(ok.location)).html, /will message you at <strong>@sokdara<\/strong>/);
});

test('a cart with any physical item still needs an address and pays delivery', async () => {
  const ctx = await start({});
  const d = addProduct(ctx.db, 'Code', 500, 5, true);
  const p = addProduct(ctx.db, 'Box', 1000, 5, false);
  const b = await customer(ctx);
  await b.submit('/shop', '/cart/add', { product_id: d, qty: 1 });
  await b.submit('/shop', '/cart/add', { product_id: p, qty: 1 });
  const page = (await b.req('/checkout')).html;
  assert.match(page, /name="address"/);
  assert.match(page, /value="cod"/);
  const ok = await b.submit('/checkout', null, { name: 'Sok', phone: '012345678', province: 'Kampot', address: 'Street 1, Kampot', payment: 'cod' });
  assert.equal(ok.status, 302);
  const o = lastOrder(ctx.db);
  assert.equal(o.is_digital, 0);
  assert.equal(o.delivery_cents, 300);
});

test('the delivery code is shown only to its owner, and only once paid', async () => {
  const ctx = await start({ wing: 'Wing 012 999 888' });
  const id = addProduct(ctx.db, 'Netflix', 450, 5, true);
  const boss = await admin(ctx);
  const buyer = await customer(ctx);
  const other = await customer(ctx);
  await buyer.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const placed = await buyer.submit('/checkout', null, { ...digitalForm, payment: 'wing' });
  const orderId = placed.location.split('/').pop();

  // admin writes the code
  assert.match((await boss.req(placed.location)).html, /Digital delivery \(code, link or account details\)/);
  const saved = await boss.submit(placed.location, `/admin/orders/${orderId}/delivery`, { delivery_info: 'user: shop1@mail.com\npass: S3cret-Pass' });
  assert.equal(saved.status, 302);

  // pending: the customer must NOT see it yet
  let view = (await buyer.req(placed.location)).html;
  assert.doesNotMatch(view, /S3cret-Pass/);
  assert.match(view, /will appear here once your order is paid/);

  // paid: now they do
  await boss.submit(placed.location, `/admin/orders/${orderId}/status`, { status: 'paid' });
  view = (await buyer.req(placed.location)).html;
  assert.match(view, /user: shop1@mail\.com\npass: S3cret-Pass/);

  // other customers can't open the order; customers can't write codes
  assert.equal((await other.req(placed.location)).status, 404);
  assert.equal((await buyer.submit('/shop', `/admin/orders/${orderId}/delivery`, { delivery_info: 'hacked' })).status, 403);
  assert.equal(ctx.db.prepare('SELECT delivery_info FROM orders WHERE id = ?').get(orderId).delivery_info, 'user: shop1@mail.com\npass: S3cret-Pass');

  // a cancelled order never shows the code
  await boss.submit(placed.location, `/admin/orders/${orderId}/status`, { status: 'cancelled' });
  assert.doesNotMatch((await buyer.req(placed.location)).html, /S3cret-Pass/);
});

test('delivery details are HTML-escaped and length-limited', async () => {
  const ctx = await start({});
  const id = addProduct(ctx.db, 'Esc', 100, 5, true);
  const boss = await admin(ctx);
  const buyer = await customer(ctx);
  await buyer.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const placed = await buyer.submit('/checkout', null, { ...digitalForm, payment: 'manual' });
  const oid = placed.location.split('/').pop();
  await boss.submit(placed.location, `/admin/orders/${oid}/delivery`, { delivery_info: '<script>alert(1)</script>' });
  await boss.submit(placed.location, `/admin/orders/${oid}/status`, { status: 'paid' });
  const view = (await buyer.req(placed.location)).html;
  assert.doesNotMatch(view, /<script>alert/);
  assert.match(view, /&lt;script&gt;/);
  await boss.submit(placed.location, `/admin/orders/${oid}/delivery`, { delivery_info: 'x'.repeat(2001) });
  assert.match(ctx.db.prepare('SELECT delivery_info FROM orders WHERE id = ?').get(oid).delivery_info, /^<script>/); // unchanged
});

test('admin can set a product as digital by choosing its type', async () => {
  const ctx = await start({});
  const boss = await admin(ctx);
  const r = await boss.submit('/admin/products/new', '/admin/products', { name: 'New Code', price: '3', stock: '5', type: 'giftcard', active: '1' });
  assert.equal(r.status, 302);
  const row = ctx.db.prepare("SELECT is_digital, product_type FROM products WHERE name = 'New Code'").get();
  assert.deepEqual({ ...row }, { is_digital: 1, product_type: 'giftcard' });
  const edit = await boss.req('/admin/products/1/edit');
  assert.match(edit.html, /<option value="giftcard" selected>Gift card<\/option>/);
  assert.match((await browser(ctx.base).req('/shop')).html, /<span class="tag">Gift card<\/span>/);
});

test('digital checkout and order page are in Khmer too', async () => {
  const ctx = await start({});
  const id = addProduct(ctx.db, 'Khmer Code', 100, 5, true);
  const b = await customer(ctx, 'km');
  await b.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const page = (await b.req('/checkout')).html;
  assert.match(page, /ឈ្មោះ Telegram ឬអ៊ីមែល/);
  assert.match(page, /ឌីជីថល៖ គ្មានថ្លៃដឹកជញ្ជូន/);
});

test('seed script adds digital samples once and never touches existing products', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-test-'));
  const dbFile = path.join(dir, 'app.db');
  const run = () => execFileSync(process.execPath, ['--no-warnings=ExperimentalWarning', path.join(__dirname, '..', 'scripts', 'seed.js')],
    { env: { ...process.env, DB_FILE: dbFile }, encoding: 'utf8' });
  try {
    const first = run();
    assert.match(first, /Added 13 sample digital products/);
    const db = openDb(dbFile);
    const rows = db.prepare('SELECT * FROM products').all();
    assert.equal(rows.length, 13);
    assert.ok(rows.every((r) => r.is_digital === 1 && r.active === 1 && r.price_cents > 0 && r.stock > 0 && r.name_km));
    assert.ok(rows.some((r) => /Mobile Legends/.test(r.name)));
    db.prepare("UPDATE products SET price_cents = 777, active = 0 WHERE name LIKE 'Netflix%'").run(); // the owner's own edit
    db.close();
    assert.match(run(), /already in the shop; nothing added/);
    const after = openDb(dbFile).prepare("SELECT price_cents, active FROM products WHERE name LIKE 'Netflix%'").get();
    assert.deepEqual({ ...after }, { price_cents: 777, active: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
