// End-to-end tests for the shop: cart, checkout, stock, orders and admin.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const { normalizePhone } = require('../src/shop');
const { parseUsd, khr } = require('../src/money');

let server, base, db;

before(async () => {
  db = openDb(':memory:');
  const built = createApp({
    sessionSecret: 'x'.repeat(40), db, rateLimit: false, khrRate: 4100,
    deliveryPhnomPenh: 150, deliveryProvince: 300, payments: { aba: 'ABA 000 123 456 - Test Shop' },
  });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function browser() {
  const jar = new Map();
  async function req(path, { method = 'GET', form } = {}) {
    const res = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form && new URLSearchParams(form),
    });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    return { status: res.status, location: res.headers.get('location'), html: await res.text() };
  }
  const csrf = (html) => html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  async function submit(getPath, postPath, fields) {
    const page = await req(getPath);
    return req(postPath || getPath, { method: 'POST', form: { _csrf: csrf(page.html), ...fields } });
  }
  return { req, submit, csrf };
}

const pw = 'correct-horse-9';
let n = 0;
async function newCustomer() {
  const b = browser();
  const email = `buyer${++n}@gmail.com`;
  const r = await b.submit('/register', null, { name: `Buyer ${n}`, email, password: pw, confirm: pw });
  assert.equal(r.status, 302);
  return { b, email };
}
// Admins have their own sign-in page; create one straight in the database and sign in there.
async function newAdmin() {
  const email = `boss${++n}@shop.com`;
  db.prepare('INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES (?, ?, ?, ?, 1)')
    .run(email, 'Boss', require('bcryptjs').hashSync(pw, 4), Date.now());
  const b = browser();
  const r = await b.submit('/login', null, { email, password: pw });
  assert.equal(r.location, '/admin');
  return { b, email };
}
const addProduct = (name, cents, stock, active = 1) =>
  Number(db.prepare('INSERT INTO products (name, price_cents, stock, active, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(name, cents, stock, active, Date.now()).lastInsertRowid);
const stockOf = (id) => db.prepare('SELECT stock FROM products WHERE id = ?').get(id).stock;
const ship = { name: 'Sok Dara', phone: '012 345 678', province: 'Phnom Penh', address: 'No. 12, St 271, Boeng Keng Kang', payment: 'cod' };

test('money and phone helpers', () => {
  assert.equal(parseUsd('12.5'), 1250);
  assert.equal(parseUsd('$3'), 300);
  assert.equal(parseUsd('1.234'), null);
  assert.equal(parseUsd('-2'), null);
  assert.equal(khr(1250, 4100), '51,300៛');
  assert.equal(normalizePhone('+855 12 345 678'), '012345678');
  assert.equal(normalizePhone('096-123-4567'), '0961234567');
  assert.equal(normalizePhone('12345'), null);
});

test('shop lists active products only, with riel prices', async () => {
  addProduct('Visible Pepper', 1250, 5);
  addProduct('Hidden Secret', 100, 5, 0);
  const { html } = await browser().req('/shop');
  assert.match(html, /Visible Pepper/);
  assert.match(html, /\$12\.50/);
  assert.match(html, /51,300៛/);
  assert.doesNotMatch(html, /Hidden Secret/);
});

test('search finds products', async () => {
  addProduct('Palm Sugar Block', 300, 5);
  const { html } = await browser().req('/shop?q=palm%20sug');
  assert.match(html, /Palm Sugar Block/);
  assert.doesNotMatch(html, /Visible Pepper/);
});

test('guest cart survives login; checkout needs an account', async () => {
  const id = addProduct('Guest Krama', 500, 10);
  const b = browser();
  await b.submit('/shop', '/cart/add', { product_id: id, qty: 2 });
  assert.match((await b.req('/cart')).html, /Guest Krama/);
  const r = await b.req('/checkout');
  assert.equal(r.status, 302);
  assert.equal(r.location, '/login');
  const email = `guest${++n}@gmail.com`;
  await b.submit('/register', null, { name: 'Guest', email, password: pw, confirm: pw });
  const cart = await b.req('/cart');
  assert.match(cart.html, /Guest Krama/);
  assert.match(cart.html, /\$10\.00/);
});

test('checkout validates delivery details', async () => {
  const id = addProduct('Val Item', 500, 10);
  const { b } = await newCustomer();
  await b.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const r = await b.submit('/checkout', null, { name: '', phone: '123', province: 'Atlantis', address: 'x', payment: 'bitcoin' });
  assert.equal(r.status, 400);
  assert.match(r.html, /full name/);
  assert.match(r.html, /Cambodian phone/);
  assert.match(r.html, /province or city/);
  assert.match(r.html, /delivery address/);
  assert.match(r.html, /payment method/);
  assert.equal(stockOf(id), 10); // nothing was taken
});

test('placing a cash-on-delivery order: totals, stock, cart cleared', async () => {
  const id = addProduct('Order Item', 1000, 5);
  const { b } = await newCustomer();
  await b.submit('/shop', '/cart/add', { product_id: id, qty: 2 });
  const r = await b.submit('/checkout', null, ship);
  assert.equal(r.status, 302);
  assert.match(r.location, /^\/orders\/\d+$/);
  const page = await b.req(r.location);
  assert.match(page.html, /Order #000/);
  assert.match(page.html, /\$20\.00/);        // subtotal
  assert.match(page.html, /\$1\.50/);         // Phnom Penh delivery
  assert.match(page.html, /\$21\.50/);        // total
  assert.match(page.html, /88,200៛/);         // 21.50 x 4100 = 88,150 -> 88,200 (nearest 100, halves round up)
  assert.match(page.html, /Cash on delivery/);
  assert.equal(stockOf(id), 3);
  assert.match((await b.req('/cart')).html, /Your cart is empty/);
});

test('provinces pay the higher delivery fee; ABA shows account details', async () => {
  const id = addProduct('Far Item', 1000, 5);
  const { b } = await newCustomer();
  await b.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const r = await b.submit('/checkout', null, { ...ship, province: 'Siem Reap', payment: 'aba' });
  const page = await b.req(r.location);
  assert.match(page.html, /\$13\.00/);
  assert.match(page.html, /ABA 000 123 456 - Test Shop/);
});

test('unconfigured payment methods are refused', async () => {
  const id = addProduct('Wing Item', 1000, 5);
  const { b } = await newCustomer();
  await b.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const r = await b.submit('/checkout', null, { ...ship, payment: 'wing' });
  assert.equal(r.status, 400);
  assert.equal(stockOf(id), 5);
});

test('cannot buy more than is in stock', async () => {
  const id = addProduct('Last One', 1000, 1);
  const a = (await newCustomer()).b;
  const c = (await newCustomer()).b;
  await a.submit('/shop', '/cart/add', { product_id: id, qty: 5 });
  await c.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const lateForm = await c.req('/checkout');                         // c opens checkout while 1 is left...
  assert.equal(lateForm.status, 200);
  assert.equal((await a.submit('/checkout', null, ship)).status, 302); // ...but a buys the last one first
  assert.equal(stockOf(id), 0);
  const r = await c.req('/checkout', { method: 'POST', form: { _csrf: c.csrf(lateForm.html), ...ship } });
  assert.equal(r.status, 302);
  assert.equal(r.location, '/cart');
  assert.match((await c.req('/cart')).html, /no longer available/);
  assert.equal(stockOf(id), 0);
});

test('customers only see their own orders; cancelling returns stock', async () => {
  const id = addProduct('Cancel Item', 1000, 4);
  const mine = (await newCustomer()).b;
  const other = (await newCustomer()).b;
  await mine.submit('/shop', '/cart/add', { product_id: id, qty: 3 });
  const placed = await mine.submit('/checkout', null, ship);
  assert.equal(stockOf(id), 1);
  assert.equal((await other.req(placed.location)).status, 404);
  assert.equal((await browser().req(placed.location)).status, 302); // guest -> login
  const done = await mine.submit(placed.location, `${placed.location}/cancel`, {});
  assert.equal(done.status, 302);
  assert.equal(stockOf(id), 4);
  assert.match((await mine.req(placed.location)).html, /Cancelled/);
});

test('admin pages are locked to admins', async () => {
  const { b } = await newCustomer();
  assert.equal((await b.req('/admin/orders')).status, 403);
  assert.equal((await b.req('/admin/products/new')).status, 403);
  const page = await b.req('/shop');
  const post = await b.req('/admin/products', { method: 'POST', form: { _csrf: page.html.match(/name="_csrf" value="([^"]+)"/)?.[1] || 'x', name: 'Hack', price: '1', stock: '1' } });
  assert.ok([403].includes(post.status));
  assert.equal((await browser().req('/admin/orders')).status, 302);
});

test('admin adds a product and manages an order', async () => {
  const { b } = await newAdmin();

  const bad = await b.submit('/admin/products/new', '/admin/products', { name: 'Bad', price: 'free', stock: '-1', image_url: 'http://x.com/a.png' });
  assert.equal(bad.status, 400);
  assert.match(bad.html, /like 12\.50/);
  assert.match(bad.html, /https:\/\//);

  const ok = await b.submit('/admin/products/new', '/admin/products', {
    name: 'Admin Mango', name_km: 'ស្វាយ', description: 'Sweet', price: '4.5', stock: '9', active: '1',
    image_url: 'https://example.com/mango.jpg' });
  assert.equal(ok.status, 302);
  const row = db.prepare("SELECT * FROM products WHERE name = 'Admin Mango'").get();
  assert.equal(row.price_cents, 450);
  const shop = await browser().req('/shop');
  assert.match(shop.html, /Admin Mango/);
  assert.match(shop.html, /ស្វាយ/);

  // a customer orders it; admin ships, then cancels
  const buyer = (await newCustomer()).b;
  await buyer.submit('/shop', '/cart/add', { product_id: row.id, qty: 4 });
  const placed = await buyer.submit('/checkout', null, ship);
  assert.equal(stockOf(row.id), 5);
  assert.match((await b.req('/admin/orders')).html, /Sok Dara/);

  const shipped = await b.submit(placed.location, `${placed.location.replace('/orders/', '/admin/orders/')}/status`, { status: 'shipped' });
  assert.equal(shipped.status, 302);
  assert.match((await buyer.req(placed.location)).html, /Shipped/);
  assert.equal((await buyer.submit('/account', `${placed.location}/cancel`, {})).status, 302); // too late for customer
  assert.equal(stockOf(row.id), 5);

  await b.submit(placed.location, `${placed.location.replace('/orders/', '/admin/orders/')}/status`, { status: 'cancelled' });
  assert.equal(stockOf(row.id), 9); // returned to stock

  const edit = await b.submit(`/admin/products/${row.id}/edit`, `/admin/products/${row.id}`, {
    name: 'Admin Mango', price: '5', stock: '9' }); // no "active" box ticked -> hidden
  assert.equal(edit.status, 302);
  assert.doesNotMatch((await browser().req('/shop')).html, /Admin Mango/);
});

test('product names are HTML-escaped', async () => {
  addProduct('<script>alert(1)</script>', 100, 1);
  const { html } = await browser().req('/shop');
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;/);
});

test('a product can have a Khmer description: Khmer pages show it, English pages and empty ones fall back to English', async () => {
  const { b } = await newAdmin();
  const form = (await b.req('/admin/products/new')).html;
  assert.match(form, /name="description_km"/);
  assert.equal((await b.submit('/admin/products/new', '/admin/products', { name: 'Desc Test', description: 'English words', description_km: 'ពាក្យខ្មែរ', price: '2', stock: '3', active: '1' })).status, 302);
  const id = db.prepare("SELECT id FROM products WHERE name = 'Desc Test'").get().id;
  assert.equal(db.prepare('SELECT description_km FROM products WHERE id = ?').get(id).description_km, 'ពាក្យខ្មែរ');
  const en = browser(); const km = browser(); await km.req('/lang/km?next=/');
  assert.match((await en.req(`/shop/${id}`)).html, /English words/);
  const khPage = (await km.req(`/shop/${id}`)).html;
  assert.match(khPage, /ពាក្យខ្មែរ/); assert.doesNotMatch(khPage, /English words/);
  assert.match((await b.req(`/admin/products/${id}/edit`)).html, /ពាក្យខ្មែរ<\/textarea>/);
  // emptied: Khmer pages show the English one again
  assert.equal((await b.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Desc Test', description: 'English words', description_km: '', price: '2', active: '1' })).status, 302);
  assert.match((await km.req(`/shop/${id}`)).html, /English words/);
  const long = await b.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Desc Test', description: 'x', description_km: 'ក'.repeat(1001), price: '2', active: '1' });
  assert.equal(long.status, 400); assert.match(long.html, /Khmer description is too long/);
});
