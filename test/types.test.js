// Product types: admin menu, shop filter, tags, game ID at checkout, and upgrading older databases.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const { PRODUCT_TYPES, DIGITAL_TYPES, TYPE_LABEL, productTypeKey } = require('../src/shopData');

let server, base, db;
const pw = 'correct-horse-9';
before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, payments: { aba: 'ABA 000 111 222' } });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
});
after(() => server.close());

function browser(lang = 'en') {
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
  return { req, submit, csrf };
}
let n = 0;
const customer = async (lang) => {
  const b = browser(lang);
  await b.submit('/register', null, { name: `Buyer ${++n}`, email: `t${n}@gmail.com`, password: pw, confirm: pw });
  return b;
};
const admin = async (lang) => { const b = browser(lang); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const add = (name, type, { stock = 20, cents = 500 } = {}) => Number(db.prepare(
  'INSERT INTO products (name, price_cents, stock, is_digital, product_type, created_at) VALUES (?, ?, ?, ?, ?, ?)')
  .run(name, cents, stock, type === 'physical' ? 0 : 1, type === 'physical' ? null : type, Date.now()).lastInsertRowid);
const row = (id) => db.prepare('SELECT is_digital, product_type FROM products WHERE id = ?').get(id);

test('the type list and labels are consistent', () => {
  assert.deepEqual(PRODUCT_TYPES, ['physical', ...DIGITAL_TYPES]);
  for (const k of PRODUCT_TYPES) assert.ok(TYPE_LABEL[k], k);
  assert.equal(productTypeKey({ is_digital: 0, product_type: 'topup' }), 'physical'); // physical ignores any stray type
  assert.equal(productTypeKey({ is_digital: 1, product_type: null }), 'other');          // older digital products
  assert.equal(productTypeKey({ is_digital: 1, product_type: 'nonsense' }), 'other');
  assert.equal(productTypeKey({ is_digital: 1, product_type: 'course' }), 'course');
});

test('admin chooses a type when adding a product; physical stores no digital type', async () => {
  const a = await admin();
  const form = (await a.req('/admin/products/new')).html;
  assert.match(form, /<select id="type" name="type">/);
  for (const k of PRODUCT_TYPES) assert.match(form, new RegExp(`<option value="${k}"`));
  assert.match(form, /<option value="physical" selected>Physical product \(shipped\)<\/option>/); // sensible default

  for (const k of PRODUCT_TYPES) {
    const r = await a.submit('/admin/products/new', '/admin/products', { name: `Made ${k}`, price: '2', stock: '3', type: k, active: '1' });
    assert.equal(r.status, 302, k);
    const saved = row(db.prepare('SELECT id FROM products WHERE name = ?').get(`Made ${k}`).id);
    assert.deepEqual({ ...saved }, k === 'physical' ? { is_digital: 0, product_type: null } : { is_digital: 1, product_type: k }, k);
  }
});

test('an unknown type is refused', async () => {
  const a = await admin();
  const before = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
  const r = await a.submit('/admin/products/new', '/admin/products', { name: 'Bad', price: '2', stock: '3', type: 'weapons' });
  assert.equal(r.status, 400);
  assert.match(r.html, /Please choose a product type/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n, before);
});

test('editing: the type is shown, can be changed, and is kept when the form omits it', async () => {
  const a = await admin();
  const id = add('Editable', 'subscription');
  assert.match((await a.req(`/admin/products/${id}/edit`)).html, /<option value="subscription" selected>Subscription<\/option>/);

  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Editable', price: '5', type: 'license', active: '1' });
  assert.deepEqual({ ...row(id) }, { is_digital: 1, product_type: 'license' });
  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Editable', price: '5', active: '1' }); // no type sent
  assert.deepEqual({ ...row(id) }, { is_digital: 1, product_type: 'license' });
  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Editable', price: '5', type: 'physical', active: '1' });
  assert.deepEqual({ ...row(id) }, { is_digital: 0, product_type: null }); // becomes a shipped product
  const bad = await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Editable', price: '5', type: 'nope' });
  assert.equal(bad.status, 400);
  assert.deepEqual({ ...row(id) }, { is_digital: 0, product_type: null });
});

test('customers cannot set a product type', async () => {
  const c = await customer();
  const id = add('Locked', 'giftcard');
  const r = await c.req(`/admin/products/${id}`, { method: 'POST', form: { _csrf: c.csrf((await c.req('/shop')).html), name: 'Locked', price: '1', type: 'physical' } });
  assert.equal(r.status, 403);
  assert.deepEqual({ ...row(id) }, { is_digital: 1, product_type: 'giftcard' });
});

test('the shop shows type tags and a filter that only lists types in use', async () => {
  db.exec('DELETE FROM order_items; DELETE FROM orders; DELETE FROM stock_log; DELETE FROM products');
  const g = add('Filter Diamonds', 'topup');
  add('Filter Netflix', 'subscription');
  add('Filter Mug', 'physical');
  const hidden = add('Filter Hidden Key', 'license');
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(hidden);

  const html = (await browser().req('/shop')).html;
  assert.match(html, /<p class="filters" role="group" aria-label="Filter by type">/);
  const chips = [...html.matchAll(/<a class="chip[^"]*" href="\/shop[^"]*"[^>]*>([^<]+)<\/a>/g)].map((m) => m[1]);
  assert.deepEqual(chips, ['All', 'Physical goods', 'Game top-up', 'Subscription']); // no Software licence: its only product is hidden
  assert.match(html, /<span class="tag">Game top-up<\/span>/);
  assert.match(html, /<span class="tag">Subscription<\/span>/);
  assert.match(html, /<a class="chip on" href="\/shop" aria-current="true">All<\/a>/);

  const topups = (await browser().req('/shop?type=topup')).html;
  assert.match(topups, /Filter Diamonds/);
  assert.doesNotMatch(topups, /Filter Netflix|Filter Mug/);
  assert.match(topups, /<a class="chip on" href="\/shop\?type=topup" aria-current="true">Game top-up<\/a>/);

  const physical = (await browser().req('/shop?type=physical')).html;
  assert.match(physical, /Filter Mug/);
  assert.doesNotMatch(physical, /Filter Diamonds|<span class="tag">/);

  // an unknown type is ignored, not an error
  assert.match((await browser().req('/shop?type=%27%3Bdrop')).html, /Filter Diamonds/);
  // the filter works together with search, and the chips keep the search word
  const both = (await browser().req('/shop?type=subscription&q=net')).html;
  assert.match(both, /Filter Netflix/);
  assert.doesNotMatch(both, /Filter Diamonds/);
  assert.match(both, /href="\/shop\?q=net"[^>]*>All</);
  assert.ok(g);
});

test('a shop with only one kind of product shows no filter', async () => {
  db.exec('UPDATE products SET active = 0');
  add('Solo Key', 'license');
  assert.doesNotMatch((await browser().req('/shop')).html, /Filter by type/);
  db.exec('UPDATE products SET active = 1');
});

test('older digital products with no type count as "Other digital"', async () => {
  db.exec('DELETE FROM products');
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, created_at) VALUES ('Legacy', 100, 5, 1, ?)").run(Date.now()).lastInsertRowid);
  add('Other Thing', 'physical');
  assert.match((await browser().req('/shop')).html, /<span class="tag">Other digital<\/span>/);
  assert.match((await browser().req('/shop?type=other')).html, /Legacy/);
  assert.match((await (await admin()).req(`/admin/products/${id}/edit`)).html, /<option value="other" selected>/);
});

test('game top-ups ask for the player ID; other digital items do not', async () => {
  db.exec('DELETE FROM products');
  const topup = add('Diamonds 86', 'topup');
  const sub = add('Music Plan', 'subscription');
  const c = await customer();

  await c.submit('/shop', '/cart/add', { product_id: sub, qty: 1 });
  assert.doesNotMatch((await c.req('/checkout')).html, /name="account_id"/);

  await c.submit('/shop', '/cart/add', { product_id: topup, qty: 1 });
  const page = (await c.req('/checkout')).html;
  assert.match(page, /name="account_id"[^>]*required/);
  assert.match(page, /Game \/ player ID \(and server, if the game has one\)/);

  const base = { name: 'Sok', phone: '012345678', contact: '@sok', payment: 'aba' };
  for (const bad of ['', 'ab', 'x'.repeat(101)]) {
    const r = await c.submit('/checkout', null, { ...base, account_id: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match(r.html, /Please enter your game or player ID/);
    assert.match(r.html, /name="account_id"/); // the field stays on the page
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(topup).stock, 20);

  const ok = await c.submit('/checkout', null, { ...base, account_id: '123456789 (2043)' });
  assert.equal(ok.status, 302);
  const order = db.prepare('SELECT * FROM orders').get();
  assert.equal(order.account_info, '123456789 (2043)');

  // the customer and the admin both see it on the order
  assert.match((await c.req(ok.location)).html, /Game \/ player ID: <strong>123456789 \(2043\)<\/strong>/);
  assert.match((await (await admin()).req(ok.location)).html, /Game \/ player ID: <strong>123456789 \(2043\)<\/strong>/);
});

test('an order with no top-up stores no player ID, and the ID is escaped on screen', async () => {
  db.exec('DELETE FROM order_items; DELETE FROM orders; DELETE FROM products');
  const sub = add('Plain Plan', 'subscription');
  const topup = add('Xss Diamonds', 'topup');
  const c = await customer();
  await c.submit('/shop', '/cart/add', { product_id: sub, qty: 1 });
  const first = await c.submit('/checkout', null, { name: 'Sok', phone: '012345678', contact: '@sok', payment: 'aba', account_id: 'ignored-id' });
  assert.equal(db.prepare('SELECT account_info FROM orders').get().account_info, ''); // not asked, so not stored
  assert.doesNotMatch((await c.req(first.location)).html, /Game \/ player ID/);

  await c.submit('/shop', '/cart/add', { product_id: topup, qty: 1 });
  const second = await c.submit('/checkout', null, { name: 'Sok', phone: '012345678', contact: '@sok', payment: 'aba', account_id: '<img src=x onerror=alert(1)>' });
  const view = (await c.req(second.location)).html;
  assert.doesNotMatch(view, /<img src=x/);
  assert.match(view, /&lt;img src=x/);
});

test('types and the player ID field are in Khmer', async () => {
  db.exec('DELETE FROM order_items; DELETE FROM orders; DELETE FROM products');
  const t1 = add('Khmer Diamonds', 'topup');
  add('Khmer Card', 'giftcard');
  const c = await customer('km');
  const shop = (await c.req('/shop')).html;
  assert.match(shop, /បញ្ចូលហ្គេម/);
  assert.match(shop, /កាតអំណោយ/);
  assert.match(shop, /aria-label="ត្រងតាមប្រភេទ"/);
  await c.submit('/shop', '/cart/add', { product_id: t1, qty: 1 });
  assert.match((await c.req('/checkout')).html, /លេខសម្គាល់ហ្គេម \/ អ្នកលេង/);
  assert.match((await (await admin('km')).req('/admin/products/new')).html, /ប្រភេទផលិតផល/);
});

test('upgrading an older database adds the new columns and keeps the data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'types-migrate-'));
  const file = path.join(dir, 'old.db');
  try {
    // the layout from before product types / game IDs existed
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
        password_hash TEXT, google_id TEXT UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_km TEXT, description TEXT NOT NULL DEFAULT '',
        price_cents INTEGER NOT NULL, image_url TEXT, stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
      CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        payment_method TEXT NOT NULL, subtotal_cents INTEGER NOT NULL, delivery_cents INTEGER NOT NULL, total_cents INTEGER NOT NULL,
        khr_rate INTEGER NOT NULL, ship_name TEXT NOT NULL, ship_phone TEXT NOT NULL, ship_province TEXT NOT NULL, ship_address TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
      INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Old Item', 250, 7, 1);
    `);
    old.close();
    const upgraded = openDb(file);
    const cols = (t) => upgraded.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    assert.ok(cols('products').includes('product_type') && cols('products').includes('is_digital'));
    assert.ok(cols('orders').includes('account_info') && cols('orders').includes('is_digital'));
    assert.deepEqual({ ...upgraded.prepare('SELECT name, stock, is_digital, product_type FROM products').get() },
      { name: 'Old Item', stock: 7, is_digital: 0, product_type: null });
    upgraded.close();
    openDb(file).close(); // running it again is harmless
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('seed script gives every sample a type, and fills a missing type on older samples only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'types-seed-'));
  const file = path.join(dir, 'app.db');
  const run = () => execFileSync(process.execPath, ['--no-warnings=ExperimentalWarning', path.join(__dirname, '..', 'scripts', 'seed.js')],
    { env: { ...process.env, DB_FILE: file }, encoding: 'utf8' });
  try {
    assert.match(run(), /Added 13 sample digital products/);
    const d = openDb(file);
    const byType = Object.fromEntries(d.prepare('SELECT product_type AS t, COUNT(*) AS n FROM products GROUP BY product_type').all().map((r) => [r.t, r.n]));
    assert.deepEqual(byType, { topup: 3, subscription: 5, license: 2, giftcard: 2, course: 1 });

    // pretend the shop was seeded by the older script: no types, old wording; the owner re-typed one product
    d.prepare('UPDATE products SET product_type = NULL').run();
    d.prepare("UPDATE products SET description = 'Send us your Player ID in the order note.' WHERE name LIKE 'Free Fire%'").run(); // owner's own text
    d.prepare("UPDATE products SET description = 'Top-up for Garena Free Fire. Send us your Player ID in the order note. Credited within minutes of payment.' WHERE name LIKE 'Free Fire%'").run();
    d.prepare("UPDATE products SET product_type = 'other', price_cents = 777 WHERE name LIKE 'Netflix%'").run(); // owner's choice
    d.prepare("UPDATE products SET description = 'My own words' WHERE name LIKE 'PUBG%'").run();
    d.close();

    assert.match(run(), /set the type on 12 existing samples/);
    const after = openDb(file);
    const get = (like) => after.prepare('SELECT * FROM products WHERE name LIKE ?').get(like);
    assert.equal(get('Mobile Legends%').product_type, 'topup');
    assert.equal(get('Netflix%').product_type, 'other');   // the owner's choice survives
    assert.equal(get('Netflix%').price_cents, 777);
    assert.match(get('Free Fire%').description, /Enter your Player ID at checkout/); // untouched old sample text is modernised
    assert.equal(get('PUBG%').description, 'My own words');                             // edited text is left alone
    after.close();
    assert.match(run(), /nothing added/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
