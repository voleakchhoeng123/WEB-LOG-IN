// Item-based stock: every unit is a specific link / code. Example: product "Gemini" with two links.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db;
const pw = 'correct-horse-9';
const LINK1 = 'www.geminilink1.com';
const LINK2 = 'www.geminilink2.com';

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, payments: { aba: 'ABA 000 111 222 - Demo' } });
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
  await b.submit('/register', null, { name: `Buyer ${++n}`, email: `i${n}@gmail.com`, password: pw, confirm: pw });
  return b;
};
const admin = async (lang) => { const b = browser(lang); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };

const stockOf = (id) => db.prepare('SELECT stock FROM products WHERE id = ?').get(id).stock;
const freeOf = (id) => db.prepare('SELECT COUNT(*) AS n FROM stock_items WHERE product_id = ? AND order_id IS NULL').get(id).n;
const valuesOf = (orderId) => db.prepare('SELECT value FROM stock_items WHERE order_id = ? ORDER BY id').all(orderId).map((r) => r.value);
// The rule that keeps everything honest: for a list product, stock always equals the items still for sale.
const inSync = (id) => assert.equal(stockOf(id), freeOf(id), 'stock must equal the number of free items');

// A product delivered from a list, filled straight into the database.
function listProduct(name, values) {
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES (?, 500, 0, 1, 'link', 'items', ?)")
    .run(name, Date.now()).lastInsertRowid);
  for (const v of values) db.prepare('INSERT INTO stock_items (product_id, value, created_at) VALUES (?, ?, ?)').run(id, v, Date.now());
  db.prepare('UPDATE products SET stock = ? WHERE id = ?').run(values.length, id);
  return id;
}
const fresh = () => db.exec('DELETE FROM stock_log; DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products');

// A customer buys `qty` of a digital product (pays by ABA, so the order waits for the admin to mark it paid).
async function buy(b, productId, qty = 1) {
  await b.submit('/shop', '/cart/add', { product_id: productId, qty });
  const r = await b.submit('/checkout', null, { name: 'Sok', phone: '012345678', contact: '@sok', payment: 'aba' });
  return r.status === 302 && /^\/orders\/\d+$/.test(r.location) ? { path: r.location, id: Number(r.location.split('/').pop()) } : { failed: r };
}
const setStatus = (a, orderPath, status) => a.submit(orderPath, `/admin/orders/${orderPath.split('/').pop()}/status`, { status });

test('the Gemini example: create the product, add two links, stock becomes 2', async () => {
  fresh();
  const a = await admin();
  const form = (await a.req('/admin/products/new')).html;
  assert.match(form, /<option value="link">Access link<\/option>/);
  assert.match(form, /name="delivery"/);

  const created = await a.submit('/admin/products/new', '/admin/products', { name: 'Gemini', price: '5', type: 'link', delivery: 'items', stock: '', active: '1' });
  assert.equal(created.status, 302);
  const p = db.prepare("SELECT * FROM products WHERE name = 'Gemini'").get();
  assert.deepEqual({ type: p.product_type, mode: p.delivery_mode, digital: p.is_digital, stock: p.stock }, { type: 'link', mode: 'items', digital: 1, stock: 0 });
  assert.equal(created.location, '/admin/products'); // creating a product ends in Products; its links are added on the Dashboard
  assert.match((await browser().req('/shop')).html, /Out of stock/); // nothing to sell yet

  const added = await a.submit(`/admin/products/${p.id}/items`, `/admin/products/${p.id}/items`, { items: `${LINK1}\n${LINK2}` });
  assert.equal(added.status, 302);
  assert.equal(stockOf(p.id), 2);
  inSync(p.id);
  const page = (await a.req(`/admin/products/${p.id}/items`)).html;
  assert.match(page, /Added 2 items\. Stock is now 2\./);
  assert.match(page, new RegExp(LINK1));
  assert.match(page, new RegExp(LINK2));
  assert.match((await browser().req('/shop')).html, /Only 2 left/);

  const log = db.prepare('SELECT old_stock, new_stock FROM stock_log').get();
  assert.deepEqual({ ...log }, { old_stock: 0, new_stock: 2 }); // the change is recorded like any stock change
});

test('adding items: trims, ignores blank lines and Windows line endings, skips duplicates', async () => {
  fresh();
  const id = listProduct('Add Test', []);
  const a = await admin();
  const add = (items) => a.submit(`/admin/products/${id}/items`, `/admin/products/${id}/items`, { items });

  await add('  one  \r\n\r\n   \r\ntwo\r\none\r\n');
  assert.deepEqual(db.prepare('SELECT value FROM stock_items ORDER BY id').all().map((r) => r.value), ['one', 'two']);
  inSync(id);

  await add('two\nthree');
  assert.equal(freeOf(id), 3);
  assert.match((await a.req(`/admin/products/${id}/items`)).html, /Added 1 items\. Stock is now 3\. Skipped 1 that were already in the list\./);

  await add('one\nthree'); // nothing new
  assert.equal(freeOf(id), 3);
  assert.match((await a.req(`/admin/products/${id}/items`)).html, /Nothing new to add/);

  for (const bad of ['', '   \n  ']) {
    await add(bad);
    assert.match((await a.req(`/admin/products/${id}/items`)).html, /Please paste at least one item/);
  }
  await add('x'.repeat(501));
  assert.match((await a.req(`/admin/products/${id}/items`)).html, /500 characters or fewer/);
  await add(Array.from({ length: 1001 }, (_, i) => `bulk-${i}`).join('\n'));
  assert.match((await a.req(`/admin/products/${id}/items`)).html, /1000 at most/);
  assert.equal(freeOf(id), 3); // none of the refused attempts changed anything
  inSync(id);

  // the same link can exist under a different product
  const other = listProduct('Other Product', []);
  await a.submit(`/admin/products/${other}/items`, `/admin/products/${other}/items`, { items: 'one' });
  assert.equal(freeOf(other), 1);
});

test('an admin can paste a long list at once; everyone else keeps the small form limit', async () => {
  fresh();
  const id = listProduct('Bulk', []);
  const a = await admin();
  const big = Array.from({ length: 600 }, (_, i) => `https://example.com/invite/${String(i).padStart(4, '0')}/${'x'.repeat(60)}`).join('\n'); // ~46 KB
  assert.ok(big.length > 40000);
  const r = await a.submit(`/admin/products/${id}/items`, `/admin/products/${id}/items`, { items: big });
  assert.equal(r.status, 302);
  assert.equal(freeOf(id), 600);
  inSync(id);

  // a customer, or a guest, sending the same size is refused before anything is read
  const C = await customer();
  const token = C.csrf((await C.req('/shop')).html);
  const refused = await C.req(`/admin/products/${id}/items`, { method: 'POST', form: { _csrf: token, items: big } });
  assert.equal(refused.status, 413);
  assert.match(refused.html, /too much to send at once/);
  assert.equal(freeOf(id), 600);
  // and the same size on any ordinary form is refused for everyone, admins included
  assert.equal((await a.req('/admin/orders/1/delivery', { method: 'POST', form: { _csrf: a.csrf((await a.req('/admin')).html), delivery_info: 'x'.repeat(20000) } })).status, 413);
});

test('an order takes the next unused item; the next buyer gets the next one; stock follows', async () => {
  fresh();
  const id = listProduct('Gemini', [LINK1, LINK2]);
  const A = await customer(); const B = await customer(); const C = await customer();

  const a = await buy(A, id);
  assert.deepEqual(valuesOf(a.id), [LINK1]); // oldest first
  assert.equal(stockOf(id), 1);
  inSync(id);

  const b = await buy(B, id);
  assert.deepEqual(valuesOf(b.id), [LINK2]);
  assert.equal(stockOf(id), 0);
  inSync(id);
  assert.notEqual(valuesOf(a.id)[0], valuesOf(b.id)[0]); // never the same item twice

  // sold out: C cannot buy
  assert.match((await C.req('/shop')).html, /Out of stock/);
  await C.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  assert.match((await C.req('/cart')).html, /Your cart is empty/);
});

test('two buyers racing for the last item: only one gets it', async () => {
  fresh();
  const id = listProduct('Last Link', [LINK1]);
  const A = await customer(); const B = await customer();
  await A.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  await B.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const bPage = await B.req('/checkout'); // B opens checkout while it is still available
  const a = await A.submit('/checkout', null, { name: 'A', phone: '012345678', contact: '@alice', payment: 'aba' });
  assert.equal(a.status, 302);
  const b = await B.req('/checkout', { method: 'POST', form: { _csrf: B.csrf(bPage.html), name: 'B', phone: '012345678', contact: '@bobby', payment: 'aba' } });
  assert.equal(b.location, '/cart');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_items WHERE order_id IS NOT NULL').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
  inSync(id);
});

test('buying several at once gets that many different items', async () => {
  fresh();
  const id = listProduct('Triple', ['k1', 'k2', 'k3', 'k4']);
  const A = await customer();
  const a = await buy(A, id, 3);
  assert.deepEqual(valuesOf(a.id), ['k1', 'k2', 'k3']);
  assert.equal(stockOf(id), 1);
  inSync(id);
});

test('the customer sees their item only after the order is paid; nobody else ever does', async () => {
  fresh();
  const id = listProduct('Gemini', [LINK1, LINK2]);
  const a = await admin();
  const A = await customer(); const B = await customer();
  const order = await buy(A, id);

  // pending: not on the customer's page, but the admin can see what was set aside
  let view = (await A.req(order.path)).html;
  assert.doesNotMatch(view, new RegExp(LINK1));
  assert.match(view, /will appear here once your order is paid/);
  const adminView = (await a.req(order.path)).html;
  assert.match(adminView, new RegExp(LINK1));
  assert.match(adminView, /sees these items once the order is Paid/);

  // nothing about it on public pages, the cart, or someone else's account
  for (const p of ['/shop', `/shop/${id}`, '/cart']) assert.doesNotMatch((await A.req(p)).html, new RegExp(`${LINK1}|${LINK2}`), p);
  assert.equal((await B.req(order.path)).status, 404);

  // paid: it appears, and only this customer's item
  await setStatus(a, order.path, 'paid');
  view = (await A.req(order.path)).html;
  assert.match(view, /<li class="item-line"><span class="acct">www\.geminilink1\.com<\/span>/);
  assert.match(view, /data-copy="www\.geminilink1\.com"/); // the Copy button holds exactly that text
  assert.doesNotMatch(view, new RegExp(LINK2));
  assert.match(view, /Your digital delivery/);
  assert.equal((await B.req(order.path)).status, 404);
  await setStatus(a, order.path, 'delivered');
  assert.match((await A.req(order.path)).html, new RegExp(LINK1)); // and it stays visible
});

test('cancelling before payment puts the item back on sale, in its old place in the queue', async () => {
  fresh();
  const id = listProduct('Gemini', [LINK1, LINK2]);
  const a = await admin();
  const A = await customer(); const B = await customer();

  const first = await buy(A, id);
  assert.deepEqual(valuesOf(first.id), [LINK1]);
  const done = await A.submit(first.path, `${first.path}/cancel`, {}); // the customer cancels their pending order
  assert.equal(done.status, 302);
  assert.equal(stockOf(id), 2);
  assert.deepEqual(valuesOf(first.id), []);
  inSync(id);
  assert.doesNotMatch((await A.req(first.path)).html, new RegExp(LINK1));

  const second = await buy(B, id); // the released link is first in line again
  assert.deepEqual(valuesOf(second.id), [LINK1]);
  await setStatus(a, second.path, 'cancelled'); // the admin cancels a pending order
  assert.equal(stockOf(id), 2);
  inSync(id);
});

test('cancelling AFTER payment never puts the delivered item back on sale', async () => {
  fresh();
  const id = listProduct('Gemini', [LINK1, LINK2]);
  const a = await admin();
  const A = await customer(); const B = await customer();

  const paid = await buy(A, id);
  await setStatus(a, paid.path, 'paid');
  assert.match((await A.req(paid.path)).html, new RegExp(LINK1)); // the customer has seen it
  await setStatus(a, paid.path, 'cancelled'); // refund
  assert.equal(stockOf(id), 1);               // not restocked
  assert.deepEqual(valuesOf(paid.id), [LINK1]); // still recorded against that order
  inSync(id);
  assert.doesNotMatch((await A.req(paid.path)).html, new RegExp(LINK1)); // a cancelled order shows no items to the customer
  const note = (await a.req(paid.path)).html;
  assert.match(note, /already delivered, so they were not returned to stock/);
  assert.match(note, new RegExp(LINK1));

  const next = await buy(B, id); // the next buyer gets a different link
  assert.deepEqual(valuesOf(next.id), [LINK2]);
  assert.equal(stockOf(id), 0);
});

test('a manual product in the same order is restocked as a number as before', async () => {
  fresh();
  const list = listProduct('Listed', ['m1', 'm2']);
  const manual = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, created_at) VALUES ('Manual', 300, 10, 1, 'subscription', ?)").run(Date.now()).lastInsertRowid);
  const a = await admin();
  const A = await customer();
  await A.submit('/shop', '/cart/add', { product_id: list, qty: 1 });
  await A.submit('/shop', '/cart/add', { product_id: manual, qty: 2 });
  const placed = await A.submit('/checkout', null, { name: 'Sok', phone: '012345678', contact: '@sok', payment: 'aba' });
  assert.equal(stockOf(list), 1);
  assert.equal(stockOf(manual), 8);
  await setStatus(a, placed.location, 'cancelled');
  assert.equal(stockOf(list), 2);
  assert.equal(stockOf(manual), 10);
  inSync(list);
});

test('removing items: only unused ones; stock and log follow', async () => {
  fresh();
  const id = listProduct('Remove Test', ['r1', 'r2', 'r3']);
  const a = await admin();
  const A = await customer();
  const order = await buy(A, id); // takes r1
  const item = (v) => db.prepare('SELECT * FROM stock_items WHERE product_id = ? AND value = ?').get(id, v);

  const given = await a.submit(`/admin/products/${id}/items`, `/admin/products/${id}/items/${item('r1').id}/delete`, {});
  assert.equal(given.status, 302);
  assert.ok(item('r1'), 'an item given to an order cannot be removed');
  assert.match((await a.req(`/admin/products/${id}/items`)).html, /already been given to an order/);

  await a.submit(`/admin/products/${id}/items`, `/admin/products/${id}/items/${item('r2').id}/delete`, {});
  assert.equal(item('r2'), undefined);
  assert.equal(stockOf(id), 1);
  inSync(id);
  assert.match((await a.req(`/admin/products/${id}/items`)).html, /Item removed\. Stock is now 1\./);
  assert.deepEqual({ ...db.prepare('SELECT old_stock, new_stock FROM stock_log ORDER BY id DESC LIMIT 1').get() }, { old_stock: 2, new_stock: 1 });

  // an item id from another product is not found
  const other = listProduct('Other', ['o1']);
  const foreign = db.prepare('SELECT id FROM stock_items WHERE product_id = ?').get(other).id;
  assert.equal((await a.submit(`/admin/products/${id}/items`, `/admin/products/${id}/items/${foreign}/delete`, {})).status, 404);
  assert.equal(freeOf(other), 1);
  assert.ok(order);
});

test('the Products list shows a list product\'s items count and its Add stock link; a typed stock number is refused', async () => {
  fresh();
  const list = listProduct('Dash List', ['d1', 'd2']);
  const plain = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, created_at) VALUES ('Dash Plain', 100, 7, 1, 'other', ?)").run(Date.now()).lastInsertRowid);
  const a = await admin();
  const products = (await a.req('/admin/products')).html;
  assert.match(products, /Dash List[\s\S]*Auto delivery/);
  assert.match(products, new RegExp(`href="/admin/products/${list}/items">Add stock</a>`));
  assert.match(products, new RegExp(`href="/admin/products/${plain}/add-stock">Add stock</a>`));
  assert.match(products, /<strong>2<\/strong>/);
  assert.match(products, /<strong>7<\/strong>/);

  const r = await a.req(`/admin/products/${list}/stock`, { method: 'POST', form: { _csrf: a.csrf((await a.req(`/admin/products/${list}/items`)).html), stock: '99' } });
  assert.equal(r.status, 302);
  assert.equal(r.location, `/admin/products/${list}/items`);
  assert.equal(stockOf(list), 2);
  assert.match((await a.req(`/admin/products/${list}/items`)).html, /is its list of items\. Add or remove items instead/);
});

test('only admins can manage items', async () => {
  fresh();
  const id = listProduct('Locked List', ['secret-1']);
  const C = await customer();
  const token = C.csrf((await C.req('/shop')).html);
  assert.equal((await C.req(`/admin/products/${id}/items`)).status, 403);
  assert.equal((await C.req(`/admin/products/${id}/items`, { method: 'POST', form: { _csrf: token, items: 'hack' } })).status, 403);
  const itemId = db.prepare('SELECT id FROM stock_items').get().id;
  assert.equal((await C.req(`/admin/products/${id}/items/${itemId}/delete`, { method: 'POST', form: { _csrf: token } })).status, 403);
  assert.equal((await browser().req(`/admin/products/${id}/items`)).location, '/login');
  assert.equal(freeOf(id), 1);
  assert.doesNotMatch((await C.req(`/admin/products/${id}/items`)).html, /secret-1/);
});

test('switching delivery mode on an existing product', async () => {
  fresh();
  const a = await admin();
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, created_at) VALUES ('Switch', 100, 8, 1, 'subscription', ?)").run(Date.now()).lastInsertRowid);
  assert.match((await a.req(`/admin/products/${id}/items`)).location || '', /\/add-stock$/); // no list yet: sent to the Add stock page

  // manual -> list: the stock becomes the number of items (none yet), and that is logged
  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Switch', price: '1', type: 'subscription', delivery: 'items', active: '1' });
  assert.equal(db.prepare('SELECT delivery_mode FROM products WHERE id = ?').get(id).delivery_mode, 'items');
  assert.equal(stockOf(id), 0);
  assert.deepEqual({ ...db.prepare('SELECT old_stock, new_stock FROM stock_log').get() }, { old_stock: 8, new_stock: 0 });

  await a.submit(`/admin/products/${id}/items`, `/admin/products/${id}/items`, { items: 's1\ns2\ns3' });
  assert.equal(stockOf(id), 3);
  const edit = (await a.req(`/admin/products/${id}/edit`)).html;
  assert.match(edit, /<option value="items" selected>/);
  assert.match(edit, new RegExp(`<strong>3</strong> items · <a href="/admin/products/${id}/items">Add stock</a>`));
  assert.doesNotMatch(edit, /name="stock"/);

  // list -> manual: the number stays and becomes editable on the dashboard again
  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Switch', price: '1', type: 'subscription', delivery: 'manual', active: '1' });
  assert.equal(stockOf(id), 3);
  assert.match((await a.req('/admin/products')).html, /<strong>3<\/strong>/);
  assert.match((await a.req(`/admin/products/${id}/add-stock`)).html, /id="exact" name="stock"/); // and its number can be corrected again

  // a physical product can never be list-based
  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Switch', price: '1', type: 'physical', delivery: 'items', active: '1' });
  assert.equal(db.prepare('SELECT delivery_mode FROM products WHERE id = ?').get(id).delivery_mode, 'manual');
  const made = await a.submit('/admin/products/new', '/admin/products', { name: 'Mug', price: '3', stock: '4', type: 'physical', delivery: 'items', active: '1' });
  assert.equal(made.location, '/admin/products');
  assert.deepEqual({ ...db.prepare("SELECT delivery_mode, stock FROM products WHERE name = 'Mug'").get() }, { delivery_mode: 'manual', stock: 4 });

  // an unknown delivery value is an error
  assert.equal((await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Switch', price: '1', delivery: 'teleport' })).status, 400);
});

test('items are escaped; only real http(s) addresses become clickable', async () => {
  fresh();
  const evil = '<script>alert(1)</script>';
  const id = listProduct('Escape', ['https://ok.example/invite?x=1&y=2', evil, 'javascript:alert(1)', 'www.plain.example']);
  const a = await admin();
  const A = await customer();
  const order = await buy(A, id, 4);
  await setStatus(a, order.path, 'paid');
  for (const who of [A, a]) {
    const html = (await who.req(order.path)).html;
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /<a href="https:\/\/ok\.example\/invite\?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">/);
    assert.doesNotMatch(html, /<a href="javascript:/i);
    assert.match(html, /<span class="acct">javascript:alert\(1\)<\/span>/);
    assert.doesNotMatch(html, /href="javascript:/i); // and gets no Open button either
    assert.match(html, /<span class="acct">www\.plain\.example<\/span>/);
  }
  assert.doesNotMatch((await a.req(`/admin/products/${id}/items`)).html, /<script>alert/);
});

test('the items page and list products are in Khmer too', async () => {
  fresh();
  const id = listProduct('Khmer List', ['kh1']);
  const a = await admin('km');
  const page = (await a.req(`/admin/products/${id}/items`)).html;
  assert.match(page, /បន្ថែមស្តុក/);
  assert.match(page, /បន្ថែមចូលស្តុក/);
  assert.match((await a.req('/admin/products')).html, /ដឹកជញ្ជូនស្វ័យប្រវត្តិ/); // the "Auto delivery" tag
  assert.match((await a.req('/admin/products/new')).html, /តើអ្នកដឹកជញ្ជូនវាដោយរបៀបណា/);
  assert.match((await a.req('/admin/products/new')).html, /តំណចូលប្រើ/); // the "Access link" type
});

test('a database from before list products upgrades cleanly', () => {
  const { DatabaseSync } = require('node:sqlite');
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'items-migrate-'));
  const file = path.join(dir, 'old.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, price_cents INTEGER NOT NULL,
      stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
      INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Old', 100, 4, 1);`);
    old.close();
    const upgraded = openDb(file);
    assert.deepEqual({ ...upgraded.prepare('SELECT stock, delivery_mode FROM products').get() }, { stock: 4, delivery_mode: 'manual' });
    assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM stock_items').get().n, 0);
    upgraded.close();
    openDb(file).close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
