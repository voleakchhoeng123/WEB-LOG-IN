// Stock is changed by hand in one place only: the dashboard. Every change is logged.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db, productId;
const pw = 'correct-horse-9';

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('cust@shop.com', 'Cust', ?, 1, 0)").run(bcrypt.hashSync(pw, 4));
  productId = Number(db.prepare("INSERT INTO products (name, name_km, price_cents, stock, created_at) VALUES ('Pepper', 'ម្រេច', 650, 10, ?)").run(Date.now()).lastInsertRowid);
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
const admin = async (lang) => { const b = browser(lang); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const stock = () => db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock;
const logRows = () => db.prepare('SELECT * FROM stock_log ORDER BY id').all();
const setStock = (b, value, was) => b.submit(`/admin/products/${productId}/add-stock`, `/admin/products/${productId}/stock`, { stock: value, ...(was !== undefined && { was }) });

const stockPage = () => `/admin/products/${productId}/add-stock`;

test('the Products list shows each product\'s stock; the exact-number form is on its Add stock page', async () => {
  const a = await admin();
  const { html } = await a.req('/admin/products');
  assert.match(html, /Pepper/);
  assert.match(html, /<span class=""><strong>10<\/strong><\/span>/);
  assert.match(html, new RegExp(`href="${stockPage()}">Add stock</a>`));
  assert.doesNotMatch(html, /<input[^>]*name="stock"/); // no number box on the list (the Stock filter is a menu)
  const page = (await a.req(`/admin/products/${productId}/add-stock`)).html;
  assert.match(page, new RegExp(`action="/admin/products/${productId}/stock"`));
  assert.match(page, /id="exact" name="stock" type="number" min="0" max="999999" value="10"/);
  assert.match(page, /name="was" value="10"/);
});

test('setting the exact stock works from the product\'s stock page and is logged with who did it', async () => {
  const a = await admin();
  const r = await setStock(a, '25', '10');
  assert.equal(r.status, 302);
  assert.equal(r.location, stockPage()); // stays on the product's stock page
  assert.equal(stock(), 25);
  const [row] = logRows();
  assert.deepEqual({ old: row.old_stock, new: row.new_stock, product: row.product_id, admin: row.admin_id }, { old: 10, new: 25, product: productId, admin: 1 });
  assert.match((await a.req(stockPage())).html, /Stock updated: Pepper, 10 → 25\./);
  // the Dashboard only reports it
  const dash = (await a.req('/admin')).html;
  assert.match(dash, /Recent stock changes/);
  assert.match(dash, /<strong>10 → 25<\/strong>\s*<span class="muted-sm">· boss@shop\.com/);
});

test('invalid stock values are refused and nothing changes', async () => {
  const a = await admin();
  const before = stock(); const logged = logRows().length;
  for (const bad of ['-1', 'abc', '1e3', '1.5', '', '1000000', ' ', '10; DROP TABLE products']) {
    const r = await setStock(a, bad);
    assert.equal(r.status, 302, JSON.stringify(bad));
    assert.equal(stock(), before, JSON.stringify(bad));
  }
  assert.equal(logRows().length, logged);
  assert.match((await a.req(stockPage())).html, /Stock must be a whole number from 0 to 999999/);
});

test('zero is allowed (sold out) and shows as out of stock in the shop', async () => {
  const a = await admin();
  await setStock(a, '0', '25');
  assert.equal(stock(), 0);
  const shop = (await browser().req('/shop')).html;
  assert.match(shop, /Out of stock/);
  assert.doesNotMatch(shop, /Add to cart/);
  await setStock(a, '25', '0');
});

test('setting the same number changes nothing and adds no log line', async () => {
  const a = await admin();
  const logged = logRows().length;
  await setStock(a, '25', '25');
  assert.equal(logRows().length, logged);
});

test('a stale page cannot overwrite stock that changed in the meantime (e.g. a sale)', async () => {
  const a = await admin();
  const page = await a.req(stockPage());
  db.prepare('UPDATE products SET stock = 20 WHERE id = ?').run(productId); // 5 sold after the page loaded
  const r = await a.req(`/admin/products/${productId}/stock`, { method: 'POST', form: { _csrf: a.csrf(page.html), stock: '30', was: '25' } });
  assert.equal(r.status, 302);
  assert.equal(stock(), 20);
  assert.match((await a.req(stockPage())).html, /changed since you opened this page \(it is now 20\)/);
  db.prepare('UPDATE products SET stock = 25 WHERE id = ?').run(productId);
});

test('the product edit form does not edit stock: it shows it and links to Add stock', async () => {
  const a = await admin();
  const edit = (await a.req(`/admin/products/${productId}/edit`)).html;
  assert.doesNotMatch(edit, /name="stock"/);
  assert.match(edit, new RegExp(`<strong>25</strong> · <a href="${stockPage()}">Add stock</a>`));

  // even a hand-made request that sends a stock value cannot change it this way
  const logged = logRows().length;
  const saved = await a.submit(`/admin/products/${productId}/edit`, `/admin/products/${productId}`, { name: 'Pepper 2', price: '7', stock: '9999', active: '1' });
  assert.equal(saved.status, 302);
  assert.equal(stock(), 25);
  assert.equal(logRows().length, logged);
  assert.equal(db.prepare('SELECT name, price_cents FROM products WHERE id = ?').get(productId).name, 'Pepper 2');

  // an invalid save shows the real stock, not what was typed
  const bad = await a.submit(`/admin/products/${productId}/edit`, `/admin/products/${productId}`, { name: '', price: 'x', stock: '777' });
  assert.equal(bad.status, 400);
  assert.match(bad.html, /<strong>25<\/strong>/);
  assert.doesNotMatch(bad.html, /value="777"|>777</); // (not just /777/: the random form token can contain it)
});

test('a new product still asks for its starting stock', async () => {
  const a = await admin();
  assert.match((await a.req('/admin/products/new')).html, /name="stock"/);
  await a.submit('/admin/products/new', '/admin/products', { name: 'Fresh', price: '2', stock: '40', active: '1' });
  assert.equal(db.prepare("SELECT stock FROM products WHERE name = 'Fresh'").get().stock, 40);
});

test('customers cannot change stock', async () => {
  const c = browser();
  await c.submit('/login', null, { email: 'cust@shop.com', password: pw });
  const before = stock(); const logged = logRows().length;
  const r = await c.req(`/admin/products/${productId}/stock`, { method: 'POST', form: { _csrf: c.csrf((await c.req('/shop')).html), stock: '999' } });
  assert.equal(r.status, 403);
  assert.equal(stock(), before);
  assert.equal(logRows().length, logged);
  assert.doesNotMatch((await c.req('/shop')).html, /name="stock"/);
});

test('orders and cancellations still adjust stock by themselves', async () => {
  const cust = browser();
  await cust.submit('/login', null, { email: 'cust@shop.com', password: pw });
  const before = stock(); const logged = logRows().length;
  await cust.submit('/shop', '/cart/add', { product_id: productId, qty: 3 });
  const placed = await cust.submit('/checkout', null, { name: 'Cust', phone: '012345678', province: 'Kampot', address: 'Street 1 Kampot', payment: 'cod' });
  assert.equal(stock(), before - 3);
  await cust.submit(placed.location, `${placed.location}/cancel`, {});
  assert.equal(stock(), before);
  assert.equal(logRows().length, logged); // the log is only for manual changes
});

test('stock screens are in Khmer too, with the Khmer product name shown', async () => {
  db.prepare("INSERT INTO products (name, name_km, price_cents, stock, created_at) VALUES ('Palm Sugar', 'ស្ករត្នោត', 300, 7, ?)").run(Date.now());
  const a = await admin('km');
  const list = (await a.req('/admin/products')).html;
  assert.match(list, /បន្ថែមស្តុក/);
  assert.match(list, /ស្ករត្នោត/);
  const dash = (await a.req('/admin')).html;
  assert.match(dash, /<h2>ទិដ្ឋភាពទូទៅនៃស្តុក<\/h2>/);
  assert.match(dash, /ត្រូវការយកចិត្តទុកដាក់/);
});
