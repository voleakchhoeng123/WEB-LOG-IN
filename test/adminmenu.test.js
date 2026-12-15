// The admin menu from the plan: More, Customers, Digital Inventory, Payments, Transactions, Delivery,
// Activity Logs, plus net profit and customer suspension.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db;
const pw = 'correct-horse-9';
const DAY = 24 * 3600 * 1000;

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
const customer = async (name = `Buyer ${++n}`, email = `m${n}@gmail.com`) => {
  const b = browser();
  await b.submit('/register', null, { name, email, password: pw, confirm: pw });
  b.email = email;
  return b;
};
const admin = async (lang) => { const b = browser(lang); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const userId = (email) => db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;

const fresh = () => db.exec(`DELETE FROM activity_log; DELETE FROM settings; DELETE FROM stock_log; DELETE FROM stock_items; DELETE FROM order_items;
  DELETE FROM orders; DELETE FROM products; DELETE FROM sessions; DELETE FROM users WHERE is_admin = 0;`);

function listProduct(name, values, { price = 500, cost = null } = {}) {
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, cost_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES (?, ?, ?, 0, 1, 'link', 'items', ?)")
    .run(name, price, cost, Date.now()).lastInsertRowid);
  for (const v of values) db.prepare('INSERT INTO stock_items (product_id, value, created_at) VALUES (?, ?, ?)').run(id, v, Date.now());
  db.prepare('UPDATE products SET stock = ? WHERE id = ?').run(values.length, id);
  return id;
}
const stockOf = (id) => db.prepare('SELECT stock FROM products WHERE id = ?').get(id).stock;

// A customer buys one digital product with ABA and the order is returned.
async function buy(b, productId, { qty = 1, payment = 'aba' } = {}) {
  await b.submit('/shop', '/cart/add', { product_id: String(productId), qty: String(qty) });
  const r = await b.submit('/checkout', null, { name: 'Sok', phone: '012345678', contact: '@sok', payment });
  const id = Number(/\/orders\/(\d+)/.exec(r.location || '')?.[1]);
  assert.ok(id, `checkout should redirect to the order, got ${r.status} ${r.location}`);
  return id;
}
const setStatus = (a, id, status) => a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status });

// ---------------------------------------------------------------- menu and More
test('the admin menu has six entries and More lists every tool in the plan, grouped', async () => {
  const a = await admin();
  const html = (await a.req('/admin/more')).html;
  const menu = html.match(/<nav class="bottom"[\s\S]*?<\/nav>/)[0];
  assert.deepEqual([...menu.matchAll(/<span>([^<]+)<\/span>\s*<\/a>/g)].map((m) => m[1]), ['Dashboard', 'Orders', 'Products', 'Inventory', 'Customers', 'More']);
  assert.match(menu, /href="\/admin\/more" aria-current="page"/);
  const groups = [...html.matchAll(/<section class="card more-group"><h2>([^<]+)<\/h2>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  assert.deepEqual(groups, ['Main', 'Sales & Finance', 'Operations', 'System']);
  for (const href of ['/admin/inventory', '/admin/customers', '/admin/payments', '/admin/transactions', '/admin/delivery', '/admin/activity', '/admin/categories', '/admin/sequence', '/admin/promotions', '/admin/staff', '/admin/notifications']) {
    assert.match(html, new RegExp(`href="${href}"`), href);
  }
  assert.equal((html.match(/<li class="soon">/g) || []).length, 0); // nothing left "coming soon"
  assert.doesNotMatch(html, /href="\/shop"|href="\/cart"/);
});

test('every admin page is for admins only', async () => {
  const c = await customer();
  const guest = browser();
  for (const p of ['/admin/more', '/admin/customers', '/admin/customers/1', '/admin/inventory', '/admin/payments', '/admin/transactions', '/admin/delivery', '/admin/activity']) {
    assert.equal((await c.req(p)).status, 403, p);
    assert.equal((await guest.req(p)).location, '/login', p);
  }
  for (const p of ['/admin/payments', '/admin/customers/1/suspend', '/admin/customers/1/reactivate']) {
    assert.equal((await c.submit('/shop', p, {})).status, 403, `POST ${p}`);
  }
});

// ---------------------------------------------------------------- customers
test('customers: list with orders, spend, last order; search and status filters', async () => {
  fresh();
  const p = listProduct('Plan', ['a-1', 'a-2', 'a-3']);
  const ann = await customer('Ann Lee', 'ann@gmail.com');
  await customer('Bob Roy', 'bob@gmail.com');
  const o = await buy(ann, p, { qty: 2 });
  const a = await admin();
  await setStatus(a, o, 'paid');
  let html = (await a.req('/admin/customers')).html;
  assert.match(html, /Ann Lee/); assert.match(html, /Bob Roy/);
  const row = (h, name) => h.split('<tr>').find((r) => r.includes(name));
  assert.match(row(html, 'Ann Lee'), /<td>1<\/td><td>\$10\.00<\/td>/); // 1 order, $10.00 spent
  assert.match(row(html, 'Bob Roy'), /<td>0<\/td><td>\$0\.00<\/td>/);
  html = (await a.req('/admin/customers?q=bob')).html;
  assert.match(html, /Bob Roy/); assert.doesNotMatch(html, /Ann Lee/);
  assert.match(html, /Showing 1 of 2 customers/);
  html = (await a.req('/admin/customers?status=buyers')).html;
  assert.match(html, /Ann Lee/); assert.doesNotMatch(html, /Bob Roy/);
  html = (await a.req('/admin/customers?status=new')).html;
  assert.match(html, /Bob Roy/); assert.doesNotMatch(html, /Ann Lee/);
  assert.doesNotMatch((await a.req('/admin/customers')).html, /Boss/); // admins are not customers
  // odd input never breaks it, and % is an ordinary letter
  for (const q of ['?q=%25', "?q='%20OR%201=1--", '?status=zzz', '?q=' + 'x'.repeat(500)]) assert.equal((await a.req(`/admin/customers${q}`)).status, 200, q);
  assert.doesNotMatch((await a.req('/admin/customers?q=%25')).html, /Ann Lee/);
});

test('customer page: details, order history, and an unknown or admin id is Not found', async () => {
  fresh();
  const p = listProduct('Plan', ['a-1']);
  const ann = await customer('Ann <b>Lee</b>', 'ann2@gmail.com');
  const o = await buy(ann, p);
  const a = await admin();
  const id = userId('ann2@gmail.com');
  const html = (await a.req(`/admin/customers/${id}`)).html;
  assert.match(html, /Ann &lt;b&gt;Lee&lt;\/b&gt;/); assert.doesNotMatch(html, /Ann <b>/);
  assert.match(html, new RegExp(`href="/orders/${o}"`));
  assert.match(html, /Suspend customer/);
  assert.equal((await a.req('/admin/customers/99999')).status, 404);
  assert.equal((await a.req(`/admin/customers/${userId('boss@shop.com')}`)).status, 404); // admins cannot be managed here
  assert.equal((await a.req('/admin/customers/abc')).status, 404);
  assert.equal((await a.submit(`/admin/customers/${id}`, `/admin/customers/${userId('boss@shop.com')}/suspend`, {})).status, 404);
  assert.equal(db.prepare("SELECT suspended_at FROM users WHERE email = 'boss@shop.com'").get().suspended_at, null);
});

test('suspending a customer signs them out at once and blocks sign-in; reactivating lets them back', async () => {
  fresh();
  const ann = await customer('Ann', 'ann3@gmail.com');
  assert.match((await ann.req('/orders')).html, /My orders/);
  const a = await admin();
  const id = userId('ann3@gmail.com');
  const r = await a.submit(`/admin/customers/${id}`, `/admin/customers/${id}/suspend`, {});
  assert.equal(r.location, `/admin/customers/${id}`);
  assert.match((await a.req(`/admin/customers/${id}`)).html, /Suspended on/);
  assert.equal((await ann.req('/orders')).location, '/login'); // their open session no longer counts
  const again = browser();
  const blocked = await again.submit('/login', null, { email: 'ann3@gmail.com', password: pw });
  assert.equal(blocked.status, 403);
  assert.match(blocked.html, /This account has been suspended/);
  assert.equal((await again.req('/orders')).location, '/login');
  const wrong = await browser().submit('/login', null, { email: 'ann3@gmail.com', password: 'nope-nope-nope' });
  assert.match(wrong.html, /Email or password is incorrect/); // a wrong password learns nothing about the suspension
  await a.submit(`/admin/customers/${id}`, `/admin/customers/${id}/reactivate`, {});
  const ok = browser();
  assert.equal((await ok.submit('/login', null, { email: 'ann3@gmail.com', password: pw })).location, '/');
  assert.match((await ok.req('/orders')).html, /My orders/);
  assert.match((await a.req('/admin/customers?status=active')).html, /Ann/);
  assert.deepEqual(db.prepare("SELECT action FROM activity_log WHERE action LIKE 'customer.%' ORDER BY id").all().map((r) => r.action), ['customer.suspended', 'customer.reactivated']);
});

// ---------------------------------------------------------------- inventory
test('inventory: available, reserved, sold and expired per product, with a status', async () => {
  fresh();
  const p = listProduct('Gemini', ['g-1', 'g-2', 'g-3', 'g-4', 'g-5', 'g-6', 'g-7', 'g-8']);
  db.prepare("UPDATE stock_items SET expires_at = ?, expired_at = ? WHERE value = 'g-8'").run(Date.now() - DAY, Date.now() - DAY); // one already expired
  db.prepare('UPDATE products SET stock = 7 WHERE id = ?').run(p);
  const c1 = await customer(); const c2 = await customer();
  const paidOrder = await buy(c1, p, { qty: 2 });   // will be paid -> sold
  await buy(c2, p);                                 // stays pending -> reserved
  const a = await admin();
  await setStatus(a, paidOrder, 'paid');
  const html = (await a.req('/admin/inventory')).html;
  const row = html.split('<tr>').find((r) => r.includes('Gemini'));
  const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
  // product | total | available | reserved | sold | expired | status
  assert.deepEqual(cells.slice(1, 7), ['8', '4', '1', '2', '1', 'Low']);
  assert.match(html, /Recent deliveries/);
  assert.match((await a.req('/admin/inventory?show=attention')).html, /Nothing matches this filter|Gemini/);
  assert.match((await a.req('/admin/inventory?show=expiring')).html, /Gemini/);
  // the page never shows a link or code in plain sight: it is masked, with the real value only inside the hidden part
  assert.match(html, /class="acct masked"/);
  assert.doesNotMatch(html.replace(/<span class="acct clear" hidden>[^<]*<\/span>/g, ''), /g-\d/);
});

test('a low or empty product is flagged', async () => {
  fresh();
  listProduct('Almost', ['x-1', 'x-2']);
  listProduct('Empty', []);
  listProduct('Plenty', ['p-1', 'p-2', 'p-3', 'p-4', 'p-5', 'p-6', 'p-7']);
  const a = await admin();
  const html = (await a.req('/admin/inventory')).html;
  const status = (name) => html.split('<tr>').find((r) => r.includes(name)).match(/badge \w+">([^<]+)</)[1];
  assert.equal(status('Almost'), 'Low'); assert.equal(status('Empty'), 'Out of stock'); assert.equal(status('Plenty'), 'In stock');
  const low = (await a.req('/admin/inventory?show=attention')).html;
  assert.match(low, /Almost/); assert.match(low, /Empty/); assert.doesNotMatch(low, /Plenty/);
});

test('items can be added with an expiry date (and a column title line is skipped); duplicates are skipped', async () => {
  fresh();
  const p = listProduct('Codes', []);
  const a = await admin();
  const future = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
  const r = await a.submit(`/admin/products/${p}/items`, null, { items: `value,expires\ncode-1, ${future}\ncode-2\ncode-2\ncode-3,${future}` });
  assert.equal(r.status, 302);
  const rows = db.prepare('SELECT value, expires_at FROM stock_items WHERE product_id = ? ORDER BY id').all(p);
  assert.deepEqual(rows.map((x) => x.value), ['code-1', 'code-2', 'code-3']);
  assert.equal(rows[1].expires_at, null);
  // the end of that day in Cambodia (UTC+7), as a moment
  const [y, m, d] = future.split('-').map(Number);
  assert.equal(rows[0].expires_at, Date.UTC(y, m - 1, d, 23, 59, 59, 999) - 7 * 3600 * 1000);
  assert.equal(stockOf(p), 3);
  const page = (await a.req(`/admin/products/${p}/items`)).html;
  assert.match(page, /Expires /); assert.match(page, /No expiry/);
});

test('bad expiry dates are refused and add nothing', async () => {
  fresh();
  const p = listProduct('Codes', []);
  const a = await admin();
  for (const [line, msg] of [['c-1, 2026-02-31', /not a real date/], ['c-1, 2020-01-01', /already passed/]]) {
    const r = await a.submit(`/admin/products/${p}/items`, null, { items: line });
    assert.equal(r.status, 302);
    assert.match((await a.req(`/admin/products/${p}/items`)).html, msg, line);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_items WHERE product_id = ?').get(p).n, 0);
  // a code that merely contains a comma is kept whole
  await a.submit(`/admin/products/${p}/items`, null, { items: 'user@mail.com,secret-pass' });
  assert.equal(db.prepare('SELECT value FROM stock_items WHERE product_id = ?').get(p).value, 'user@mail.com,secret-pass');
});

test('an item whose date has passed stops being for sale and the stock number follows', async () => {
  fresh();
  const p = listProduct('Soon gone', ['s-1', 's-2', 's-3']);
  db.prepare("UPDATE stock_items SET expires_at = ? WHERE value = 's-1'").run(Date.now() - 1000);
  assert.equal(stockOf(p), 3); // nobody has looked yet
  const c = await customer();
  const shop = (await c.req('/shop')).html; // any shop visit tidies up
  assert.match(shop, /Soon gone/);
  assert.equal(stockOf(p), 2);
  assert.ok(db.prepare("SELECT expired_at FROM stock_items WHERE value = 's-1'").get().expired_at);
  const o = await buy(c, p, { qty: 2 });
  assert.deepEqual(db.prepare('SELECT value FROM stock_items WHERE order_id = ? ORDER BY id').all(o).map((r) => r.value), ['s-2', 's-3']);
  // and with only an expired item left, it is sold out
  fresh();
  const q = listProduct('Old', ['o-1']);
  db.prepare("UPDATE stock_items SET expires_at = ? WHERE value = 'o-1'").run(Date.now() - 1000);
  const c2 = await customer();
  assert.doesNotMatch((await c2.req('/shop')).html, /name="product_id"/); // nothing to buy
  assert.equal(stockOf(q), 0);
});

test('items that expire soonest are sold first', async () => {
  fresh();
  const p = listProduct('Order', []);
  const now = Date.now();
  const ins = db.prepare('INSERT INTO stock_items (product_id, value, created_at, expires_at) VALUES (?, ?, ?, ?)');
  ins.run(p, 'never', now, null); ins.run(p, 'later', now, now + 20 * DAY); ins.run(p, 'sooner', now, now + 2 * DAY);
  db.prepare('UPDATE products SET stock = 3 WHERE id = ?').run(p);
  const c = await customer();
  const o = await buy(c, p, { qty: 2 });
  assert.deepEqual(db.prepare('SELECT value FROM stock_items WHERE order_id = ? ORDER BY expires_at').all(o).map((r) => r.value), ['sooner', 'later']);
});

test('mark expired and make available again keep stock in step, and are logged', async () => {
  fresh();
  const p = listProduct('Toggle', ['t-1', 't-2']);
  const a = await admin();
  const id = db.prepare("SELECT id FROM stock_items WHERE value = 't-1'").get().id;
  await a.submit(`/admin/products/${p}/items`, `/admin/products/${p}/items/${id}/expire`, {});
  assert.equal(stockOf(p), 1);
  assert.match((await a.req(`/admin/products/${p}/items`)).html, /Expired items/);
  await a.submit(`/admin/products/${p}/items`, `/admin/products/${p}/items/${id}/restore`, {});
  assert.equal(stockOf(p), 2);
  // an item that has been given to an order cannot be expired
  const c = await customer(); const o = await buy(c, p, { qty: 1 });
  const taken = db.prepare('SELECT id FROM stock_items WHERE order_id = ?').get(o).id;
  const r = await a.submit(`/admin/products/${p}/items`, `/admin/products/${p}/items/${taken}/expire`, {});
  assert.equal(r.status, 302);
  assert.equal(db.prepare('SELECT expired_at FROM stock_items WHERE id = ?').get(taken).expired_at, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action IN ('items.expired','items.restored')").get().n, 2);
  assert.equal((await a.req(`/admin/products/${p}/items/${id}/expire`, { method: 'POST', form: {} })).status, 403); // no CSRF token
});

test('product items page: counts, masked values and the delivery history', async () => {
  fresh();
  const p = listProduct('Netflix', ['https://flix.example.com/login/abc123', 'plain-secret-1']);
  const c = await customer('Dara', 'dara@gmail.com');
  const o = await buy(c, p);
  const a = await admin();
  await setStatus(a, o, 'paid');
  const html = (await a.req(`/admin/products/${p}/items`)).html;
  assert.match(html, /Delivery history/);
  assert.match(html, /Dara/); assert.match(html, /dara@gmail\.com/);
  assert.match(html, new RegExp(`href="/orders/${o}"`));
  assert.match(html, /<span class="badge paid">Sold<\/span>/);
  assert.match(html, /https:\/\/flix\.example\.com\/••••/); // a link is masked down to its site
  assert.match(html, /data-reveal/);
  assert.doesNotMatch(html.replace(/<span class="acct clear" hidden>[^<]*<\/span>/g, ''), /abc123|plain-secret-1/);
  assert.match(html, /type="file"[^>]*data-load-into="#items"/);
});

// ---------------------------------------------------------------- payments
test('payments page shows every method; .env accounts are the starting point', async () => {
  fresh();
  const a = await admin();
  const html = (await a.req('/admin/payments')).html;
  for (const m of ['cod', 'aba', 'wing', 'acleda']) assert.match(html, new RegExp(`name="${m}_enabled"`), m);
  assert.match(html, /value="ABA 000 111 222 - Demo"/);
  assert.match(html, /name="aba_enabled" value="1" checked/);
  assert.match(html, /name="cod_enabled" value="1" checked/);
  assert.doesNotMatch(html, /name="wing_enabled" value="1" checked/); // no Wing account yet
  assert.match(html, /Payment monitor/);
});

test('payment settings change checkout at once: turn one off, add one, set a fee', async () => {
  fresh();
  const a = await admin();
  const p = Number(db.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Parcel', 1000, 50, ?)").run(Date.now()).lastInsertRowid);
  const c = await customer();
  await c.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  let co = (await c.req('/checkout')).html;
  assert.match(co, /value="cod"/); assert.match(co, /value="aba"/); assert.doesNotMatch(co, /value="wing"/);
  const r = await a.submit('/admin/payments', null, { cod_enabled: '', aba_enabled: '1', aba_account: 'ABA 1', aba_fee: '2', wing_enabled: '1', wing_account: 'Wing 077 111 222', wing_fee: '1.5' });
  assert.equal(r.location, '/admin/payments');
  co = (await c.req('/checkout')).html;
  assert.doesNotMatch(co, /value="cod"/); assert.match(co, /value="aba"/); assert.match(co, /value="wing"/);
  // a turned-off method cannot be sneaked in
  const bad = await c.submit('/checkout', null, { name: 'Sok', phone: '012345678', province: 'Phnom Penh', address: 'Street 1, Phnom Penh', payment: 'cod' });
  assert.equal(bad.status, 400);
  // the fee is worked out and kept with the order: (10.00 + 1.50 delivery) * 1.5%
  const ok = await c.submit('/checkout', null, { name: 'Sok', phone: '012345678', province: 'Phnom Penh', address: 'Street 1, Phnom Penh', payment: 'wing' });
  const id = Number(/\/orders\/(\d+)/.exec(ok.location)[1]);
  assert.equal(db.prepare('SELECT fee_cents FROM orders WHERE id = ?').get(id).fee_cents, 17); // 11.50 * 1.5% = 0.1725 -> 17 cents
  assert.match((await c.req(`/orders/${id}`)).html, /Wing 077 111 222/); // the account the admin typed is what the customer is told
  // changing the fee later never rewrites the old order
  await a.submit('/admin/payments', null, { aba_enabled: '1', aba_account: 'ABA 1', aba_fee: '2', wing_enabled: '1', wing_account: 'Wing 077 111 222', wing_fee: '5', cod_enabled: '1' });
  assert.equal(db.prepare('SELECT fee_cents FROM orders WHERE id = ?').get(id).fee_cents, 17);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action = 'payment.settings'").get().n, 2);
});

test('payment settings are checked: nothing is saved when something is wrong', async () => {
  fresh();
  const a = await admin();
  const base_ = { cod_enabled: '1', aba_enabled: '1', aba_account: 'ABA 9' };
  const cases = [
    [{ ...base_, aba_fee: '25' }, /percentage from 0 to 20/],
    [{ ...base_, aba_fee: 'abc' }, /percentage from 0 to 20/],
    [{ ...base_, aba_fee: '-1' }, /percentage from 0 to 20/],
    [{ ...base_, wing_enabled: '1', wing_account: '' }, /Add the account details for Wing before turning it on/],
    [{ ...base_, aba_account: 'x'.repeat(201) }, /200 characters/],
    [{ aba_account: 'ABA 9' }, /Keep at least one payment method turned on/],
  ];
  for (const [form, msg] of cases) {
    const r = await a.submit('/admin/payments', null, form);
    assert.equal(r.status, 400, JSON.stringify(form));
    assert.match(r.html, msg);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM settings').get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action = 'payment.settings'").get().n, 0);
  // account details are escaped on the page
  await a.submit('/admin/payments', null, { cod_enabled: '1', aba_enabled: '1', aba_account: '"><script>alert(1)</script>' });
  const html = (await a.req('/admin/payments')).html;
  assert.doesNotMatch(html, /<script>alert/); assert.match(html, /&lt;script&gt;/);
});

test('digital orders skip cash even when only cash and a manual fallback are left', async () => {
  fresh();
  const a = await admin();
  await a.submit('/admin/payments', null, { cod_enabled: '1', aba_enabled: '', aba_account: 'ABA 1' }); // online off
  const p = listProduct('Digi', ['d-1']);
  const c = await customer();
  await c.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  const co = (await c.req('/checkout')).html;
  assert.doesNotMatch(co, /value="cod"/);
  assert.match(co, /value="manual"/);
});

test('the payment monitor and Transactions show what came in, the fee, and who checked it', async () => {
  fresh();
  const a = await admin();
  await a.submit('/admin/payments', null, { cod_enabled: '1', aba_enabled: '1', aba_account: 'ABA 1', aba_fee: '1' });
  const p = listProduct('Money', ['m-1', 'm-2', 'm-3'], { price: 1000 });
  const c = await customer('Mony', 'mony@gmail.com');
  const o1 = await buy(c, p, { qty: 2 }); // $20.00, fee $0.20
  await buy(c, p);                        // $10.00 pending
  await setStatus(a, o1, 'paid');
  const pay = (await a.req('/admin/payments')).html;
  const monitor = pay.slice(pay.indexOf('Payment monitor'));
  const abaRow = monitor.split('<tr>').find((r) => r.includes('ABA Pay'));
  assert.match(abaRow, /<td>1<\/td><td>\$20\.00<\/td><td>\$0\.20<\/td><td><strong>\$19\.80<\/strong><\/td>\s*<td>1 · \$10\.00<\/td>/);
  const html = (await a.req('/admin/transactions')).html;
  assert.match(html, new RegExp(`href="/orders/${o1}"`));
  assert.match(html, /Sok/); assert.match(html, /boss@shop\.com/); // the name on the order, and who marked it paid
  assert.match(html, /\$20\.00<\/td><td>\$0\.20<\/td><td><strong>\$19\.80/);
  assert.equal(db.prepare('SELECT paid_by FROM orders WHERE id = ?').get(o1).paid_by, userId('boss@shop.com'));
  assert.equal(((await a.req('/admin/transactions')).html.match(/href="\/orders\/\d+"/g) || []).filter((h) => h.includes(`/orders/${o1}"`)).length >= 1, true);
  // pending orders are not transactions
  assert.equal((html.match(/<tr><td><a href="\/orders\//g) || []).length, 1);
  // filters
  assert.match((await a.req('/admin/transactions?method=wing')).html, /No payments match/);
  assert.match((await a.req('/admin/transactions?method=aba&range=7d')).html, /Sok/);
  for (const q of ['?method=zzz', '?range=zzz', "?method=aba'--"]) assert.equal((await a.req(`/admin/transactions${q}`)).status, 200, q);
  // marking it paid again does not change who first checked it
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('second@shop.com', 'Second', 'x', 1, 1)").run();
  await setStatus(a, o1, 'shipped');
  assert.equal(db.prepare('SELECT paid_by FROM orders WHERE id = ?').get(o1).paid_by, userId('boss@shop.com'));
  db.prepare("DELETE FROM users WHERE email = 'second@shop.com'").run();
});

test('Transactions, Activity and Delivery are read-only: no forms at all (Transactions has only its filter)', async () => {
  const a = await admin();
  for (const [p, forms] of [['/admin/transactions', 1], ['/admin/activity', 0], ['/admin/delivery', 0]]) {
    const html = (await a.req(p)).html;
    assert.equal((html.match(/<form/g) || []).length, forms, p);
    assert.doesNotMatch(html, /action="\/logout"/, p); // Log out lives in More now, not in the header
  }
});

// ---------------------------------------------------------------- delivery
test('delivery: everything paid and waiting, with a way to filter digital and parcels', async () => {
  fresh();
  const a = await admin();
  const manual = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, created_at) VALUES ('Top-up', 500, 9, 1, 'topup', ?)").run(Date.now()).lastInsertRowid);
  const parcel = Number(db.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Parcel', 500, 9, ?)").run(Date.now()).lastInsertRowid);
  const auto = listProduct('Auto', ['a-1']);
  const c = await customer('Vuth', 'vuth@gmail.com');
  await c.submit('/shop', '/cart/add', { product_id: String(manual), qty: '1' });
  const o1 = Number(/\/orders\/(\d+)/.exec((await c.submit('/checkout', null, { name: 'Vuth', phone: '012345678', contact: '@vuth', account_id: 'P-123', payment: 'aba' })).location)[1]);
  await c.submit('/shop', '/cart/add', { product_id: String(parcel), qty: '1' });
  const o2 = Number(/\/orders\/(\d+)/.exec((await c.submit('/checkout', null, { name: 'Vuth', phone: '012345678', province: 'Kampot', address: 'Street 9, Kampot', payment: 'cod' })).location)[1]);
  const o3 = await buy(c, auto);
  for (const o of [o1, o2, o3]) await setStatus(a, o, 'paid');
  const html = (await a.req('/admin/delivery')).html;
  assert.match(html, new RegExp(`href="/orders/${o1}"`)); assert.match(html, new RegExp(`href="/orders/${o2}"`));
  assert.doesNotMatch(html, new RegExp(`href="/orders/${o3}"`)); // filled automatically: nothing to do
  assert.match(html, /P-123/); assert.match(html, /Ship to Kampot/); assert.match(html, /Send the code or link/);
  const cards = [...html.matchAll(/<span class="stat-n">(\d+)<\/span><span class="stat-l">([^<]+)</g)].map((m) => `${m[2]}=${m[1]}`);
  assert.deepEqual(cards, ['Digital to send=1', 'Parcels to ship=1', 'Delivered automatically=1']);
  const sendOnly = (await a.req('/admin/delivery?kind=send')).html;
  assert.match(sendOnly, new RegExp(`href="/orders/${o1}"`)); assert.doesNotMatch(sendOnly, new RegExp(`href="/orders/${o2}"`));
  await setStatus(a, o2, 'shipped');
  assert.doesNotMatch((await a.req('/admin/delivery')).html, new RegExp(`href="/orders/${o2}"`));
  assert.equal((await a.req('/admin/delivery?kind=%27')).status, 200);
});

test('delivery with nothing waiting says so', async () => {
  fresh();
  const a = await admin();
  assert.match((await a.req('/admin/delivery')).html, /Nothing is waiting to be sent\./);
});

// ---------------------------------------------------------------- net profit and customers on the dashboard
test('cost is optional on the product form, validated, and kept when the form omits it', async () => {
  fresh();
  const a = await admin();
  const form = { name: 'Costly', price: '10.00', stock: '5', type: 'physical', active: '1' };
  let r = await a.submit('/admin/products/new', '/admin/products', { ...form, cost: '6.50' });
  assert.equal(r.status, 302);
  const id = db.prepare("SELECT id, cost_cents FROM products WHERE name = 'Costly'").get();
  assert.equal(id.cost_cents, 650);
  assert.match((await a.req(`/admin/products/${id.id}/edit`)).html, /name="cost"[^>]*value="6\.50"/);
  r = await a.submit('/admin/products/new', '/admin/products', { ...form, name: 'Free cost', cost: '' });
  assert.equal(db.prepare("SELECT cost_cents FROM products WHERE name = 'Free cost'").get().cost_cents, null);
  r = await a.submit('/admin/products/new', '/admin/products', { ...form, name: 'Bad cost', cost: 'abc' });
  assert.equal(r.status, 400); assert.match(r.html, /Your cost must be a number/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Bad cost'").get().n, 0);
  await a.submit(`/admin/products/${id.id}/edit`, `/admin/products/${id.id}`, { name: 'Costly', price: '12.00', type: 'physical', active: '1' }); // no cost field sent
  assert.equal(db.prepare('SELECT cost_cents, price_cents FROM products WHERE id = ?').get(id.id).cost_cents, 650);
  await a.submit(`/admin/products/${id.id}/edit`, `/admin/products/${id.id}`, { name: 'Costly', price: '12.00', type: 'physical', active: '1', cost: '' }); // cleared on purpose
  assert.equal(db.prepare('SELECT cost_cents FROM products WHERE id = ?').get(id.id).cost_cents, null);
});

test('net profit = sales of products - their cost - payment fees; the cost is frozen at purchase', async () => {
  fresh();
  const a = await admin();
  await a.submit('/admin/payments', null, { cod_enabled: '1', aba_enabled: '1', aba_account: 'ABA 1', aba_fee: '10' });
  const withCost = listProduct('With cost', ['w-1', 'w-2', 'w-3'], { price: 1000, cost: 600 });
  const noCost = listProduct('No cost', ['n-1'], { price: 500 });
  const c = await customer();
  const o1 = await buy(c, withCost, { qty: 2 }); // sales 20.00, cost 12.00, fee 10% = 2.00
  const o2 = await buy(c, noCost);               // sales 5.00, cost unknown, fee 0.50
  await setStatus(a, o1, 'paid'); await setStatus(a, o2, 'paid');
  db.prepare('UPDATE products SET cost_cents = 999 WHERE id = ?').run(withCost); // changing the cost later must not change old orders
  const html = (await a.req('/admin/admin-never')).status; // sanity: unknown admin pages 404
  assert.equal(html, 404);
  const dash = (await a.req('/admin?range=30d')).html;
  assert.match(dash, /<span class="stat-n">\$10\.50<\/span><span class="stat-l">Net profit<\/span>/); // 25.00 - 12.00 - 2.50
  assert.match(dash, /1 sold product has no cost set/);
  assert.match(dash, /<span class="stat-n">1<\/span><span class="stat-l">Total customers<\/span>/);
  // a cancelled order is not profit
  await setStatus(a, o2, 'cancelled');
  assert.match((await a.req('/admin?range=30d')).html, /<span class="stat-n">\$6\.00<\/span><span class="stat-l">Net profit<\/span>/); // 20.00 - 12.00 - 2.00
});

test('Total customers counts customers only, and shows how many are suspended', async () => {
  fresh();
  await customer(); await customer();
  const a = await admin();
  assert.match((await a.req('/admin')).html, /<span class="stat-n">2<\/span><span class="stat-l">Total customers<\/span>/);
  db.prepare('UPDATE users SET suspended_at = 1 WHERE id = (SELECT MIN(id) FROM users WHERE is_admin = 0)').run();
  assert.match((await a.req('/admin')).html, /1 suspended/);
});

// ---------------------------------------------------------------- activity log
test('activity log records admin changes, newest first, with who and what, and can be filtered', async () => {
  fresh();
  const a = await admin();
  await a.submit('/admin/products/new', '/admin/products', { name: 'Logged', price: '10.00', stock: '5', type: 'physical', active: '1' });
  const id = db.prepare("SELECT id FROM products WHERE name = 'Logged'").get().id;
  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Logged', price: '12.50', type: 'physical', active: '1' });
  await a.submit(`/admin/products/${id}/add-stock`, null, { quantity: '5' });
  await a.submit('/admin/categories', null, { name: 'Games' });
  const html = (await a.req('/admin/activity')).html;
  for (const re of [/Added the product Logged/, /Changed the price of Logged from \$10\.00 to \$12\.50/, /Added stock to Logged: 5 → 10/, /Added the category Games/, /boss@shop\.com/]) assert.match(html, re);
  assert.ok(html.indexOf('Added the category Games') < html.indexOf('Added the product Logged'), 'newest first');
  assert.match((await a.req('/admin/activity?group=stock')).html, /Added stock to Logged/);
  assert.doesNotMatch((await a.req('/admin/activity?group=stock')).html, /Added the category/);
  assert.equal((await a.req('/admin/activity?group=zzz')).status, 200);
  assert.equal((await a.req("/admin/activity?group=x'--")).status, 200);
});

test('order status, delivery, items and sign-ins are logged; a failed change is not', async () => {
  fresh();
  const a = await admin();
  const p = listProduct('L', ['l-1', 'l-2']);
  const c = await customer();
  const o = await buy(c, p);
  await setStatus(a, o, 'paid');
  await a.submit(`/orders/${o}`, `/admin/orders/${o}/delivery`, { delivery_info: 'hello' });
  await a.submit(`/admin/products/${p}/items`, null, { items: 'l-3' });
  await a.submit(`/admin/products/${p}/items`, null, { items: 'l-3' }); // nothing new: not logged
  const actions = db.prepare('SELECT action FROM activity_log ORDER BY id').all().map((r) => r.action);
  assert.deepEqual(actions, ['admin.login', 'order.status', 'order.delivery', 'items.added']);
  const html = (await a.req('/admin/activity')).html;
  assert.match(html, /Changed order #\d+ from Pending to Paid/);
  assert.match(html, /Added 1 items to L/);
  assert.match(html, /Signed in/);
});

test('names in the log are escaped, and a customer never sees it', async () => {
  fresh();
  const a = await admin();
  await a.submit('/admin/categories', null, { name: '<img src=x onerror=alert(1)>' });
  const html = (await a.req('/admin/activity')).html;
  assert.doesNotMatch(html, /<img src=x/); assert.match(html, /&lt;img src=x/);
  assert.equal((await (await customer()).req('/admin/activity')).status, 403);
});

// ---------------------------------------------------------------- Khmer and the menu icons
test('the new admin pages are in Khmer', async () => {
  fresh();
  const a = await admin('km');
  const p = listProduct('ខ្មែរ', ['k-1']);
  const c = await customer();
  await buy(c, p);
  for (const [path, word] of [['/admin/more', 'ច្រើនទៀត'], ['/admin/customers', 'អតិថិជន'], ['/admin/inventory', 'ស្តុកឌីជីថល'], ['/admin/payments', 'ការទូទាត់'],
    ['/admin/transactions', 'ប្រតិបត្តិការ'], ['/admin/delivery', 'ដឹកជូន'], ['/admin/activity', 'កំណត់ត្រាសកម្មភាព'], [`/admin/products/${p}/items`, 'ប្រវត្តិនៃការដឹកជូន'],
    ['/admin', 'ប្រាក់ចំណេញសុទ្ធ']]) {
    const html = (await a.req(path)).html;
    assert.match(html, /<html lang="km">/, path);
    assert.match(html, new RegExp(word), path);
  }
  const act = (await a.req('/admin/activity')).html;
  assert.match(act, /បានចូលគណនី/);
});

// ---------------------------------------------------------------- sign-in pages
test('the Log in page is shared; it explains the shop, in Khmer too', async () => {
  const g = browser();
  const login = (await g.req('/login')).html;
  assert.match(login, /<nav class="bottom"/); assert.match(login, /href="\/register" class="btn small"/);
  assert.match(login, /Your digital products, delivered fast\./);
  assert.doesNotMatch(login, /Passwords stored hashed/);
  // a wrong admin password stays on the same page with the usual message
  const bad = await g.submit('/login', null, { email: 'boss@shop.com', password: 'nope-nope-nope' });
  assert.match(bad.html, /Email or password is incorrect/);
  assert.match(bad.html, /<h1>Log in<\/h1>/);
  const kh = (await browser('km').req('/login')).html;
  assert.match(kh, /ផលិតផលឌីជីថលរបស់អ្នក ដឹកជូនយ៉ាងរហ័ស/);
});

// ---------------------------------------------------------------- the Home storefront
test('Home shows the shop: headline, search, categories, new products, steps and accepted payments', async () => {
  fresh();
  db.exec('DELETE FROM categories');
  const cat = Number(db.prepare("INSERT INTO categories (name, name_km, created_at) VALUES ('Games', 'ហ្គេម', 1)").run().lastInsertRowid);
  const ids = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'].map((name, i) => Number(db.prepare(
    "INSERT INTO products (name, price_cents, stock, is_digital, product_type, category_id, created_at) VALUES (?, ?, 9, 1, 'topup', ?, ?)").run(name, 500 + i, cat, Date.now() + i).lastInsertRowid));
  db.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Sold out one', 100, 0, ?)").run(Date.now());
  db.prepare("INSERT INTO products (name, price_cents, stock, active, created_at) VALUES ('Hidden one', 100, 5, 0, ?)").run(Date.now());
  const g = browser();
  const html = (await g.req('/')).html;
  assert.match(html, /Digital products, delivered fast\./);
  assert.match(html, /<form class="search hero-search" method="get" action="\/shop"/);
  assert.match(html, new RegExp(`href="/shop\\?category=${cat}">Games<`));
  assert.match(html, /<h2>New arrivals<\/h2>/);
  for (const n of ['Alpha', 'Foxtrot']) assert.match(html, new RegExp(n));
  assert.doesNotMatch(html, /Sold out one|Hidden one/); // only what can be bought
  assert.ok(html.indexOf('Foxtrot') < html.indexOf('Alpha'), 'newest first');
  assert.match(html, /How it works/); assert.match(html, /Choose a product/);
  assert.match(html, /We accept[\s\S]*Cash on delivery/);
  assert.match(html, /href="\/register">Create account/); // a guest is invited to sign up
  assert.match(html, /action="\/cart\/add"/); // add to cart straight from Home
  // best sellers appear once something has sold
  assert.doesNotMatch(html, /<h2>Best sellers<\/h2>/);
  const c = await customer('Chan', 'chan@gmail.com');
  await c.submit('/shop', '/cart/add', { product_id: String(ids[2]), qty: '2' });
  await c.submit('/checkout', null, { name: 'Chan', phone: '012345678', contact: '@chan', account_id: 'P-1234', payment: 'aba' });
  const o = db.prepare('SELECT id FROM orders ORDER BY id DESC LIMIT 1').get().id;
  await setStatus(await admin(), o, 'paid');
  const after = (await browser().req('/')).html;
  assert.match(after, /<h2>Best sellers<\/h2>[\s\S]*Charlie/);
});

test('Home for a customer greets them and has no sign-up button; admins keep their card; empty shop is calm', async () => {
  fresh();
  const c = await customer('Sreyneang', 'sn@gmail.com');
  let html = (await c.req('/')).html;
  assert.match(html, /Welcome, Sreyneang/); assert.match(html, /You are logged in/); assert.match(html, /href="\/orders">My orders/);
  assert.doesNotMatch(html, /href="\/register">Create account/);
  assert.match(html, /No products yet\. Please check back soon\./);
  assert.doesNotMatch(html, /undefined|NaN/);
  const a = await admin();
  html = (await a.req('/')).html;
  assert.match(html, /Open dashboard/); assert.doesNotMatch(html, /New arrivals/);
});

test('names on Home are escaped and Home is in Khmer', async () => {
  fresh();
  db.prepare("INSERT INTO products (name, name_km, price_cents, stock, created_at) VALUES ('<script>alert(1)</script>', 'ឈ្មោះខ្មែរ', 100, 5, ?)").run(Date.now());
  const html = (await browser('km').req('/')).html;
  assert.doesNotMatch(html, /<script>alert/); assert.match(html, /&lt;script&gt;/);
  assert.match(html, /ឈ្មោះខ្មែរ/);
  assert.match(html, /ផលិតផលឌីជីថល ដឹកជូនយ៉ាងរហ័ស/);
  assert.match(html, /របៀបដំណើរការ/);
});

// ---------------------------------------------------------------- friendlier Cart and Orders
test('an empty cart is a friendly page with things to buy; an empty Orders page is too', async () => {
  fresh();
  const p1 = listProduct('Suggest A', ['a-1']);
  db.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Out one', 100, 0, ?)").run(Date.now());
  const c = await customer('Mia', 'mia@gmail.com');
  let html = (await c.req('/cart')).html;
  assert.match(html, /class="card empty-state"/);
  assert.match(html, /<h1>Your cart is empty\.<\/h1>/);
  assert.match(html, /href="\/shop">Browse products/);
  assert.match(html, /You might like/); assert.match(html, /Suggest A/);
  assert.doesNotMatch(html, /Out one/); // only things that can be bought
  assert.match(html, /name="product_id" value="/); // they can add one right there
  html = (await c.req('/orders')).html;
  assert.match(html, /You have no orders yet\./); assert.match(html, /Popular right now/); assert.match(html, /Suggest A/);
  assert.match(html, /href="\/shop">Start shopping/);
  // with something in the cart the page is the normal cart, with a way to keep shopping
  await c.submit('/shop', '/cart/add', { product_id: String(p1), qty: '1' });
  html = (await c.req('/cart')).html;
  assert.doesNotMatch(html, /empty-state/); assert.match(html, /Continue shopping/);
});

test('My orders shows each order as a card: what is in it, the total, and what happens next', async () => {
  fresh();
  const p = listProduct('Card Item', ['c-1', 'c-2', 'c-3']);
  const c = await customer('Lina', 'lina@gmail.com');
  const o1 = await buy(c, p, { qty: 2 });
  const o2 = await buy(c, p);
  const a = await admin();
  await setStatus(a, o1, 'paid');
  const html = (await c.req('/orders')).html;
  assert.equal((html.match(/class="order-card"/g) || []).length, 2);
  assert.match(html, /Card Item × 2/); assert.match(html, /Card Item × 1/);
  assert.ok(html.indexOf(`/orders/${o2}"`) < html.indexOf(`/orders/${o1}"`), 'newest first');
  assert.match(html, /Waiting for your payment/); assert.match(html, /Paid\. Your code or link is ready below\./);
  // a code is never promised (or shown) before payment
  const pendingCard = html.split(/<li[ >]/).find((x) => x.includes(`/orders/${o2}"`));
  assert.doesNotMatch(pendingCard, /ready below/);
  assert.doesNotMatch(html, /c-[123]/);
  assert.doesNotMatch(html, /undefined|NaN/);
});

test('an order page shows how far it has come; digital orders skip Shipped; cancelled shows a notice', async () => {
  fresh();
  const digi = listProduct('Digi', ['d-1', 'd-2']);
  const parcel = Number(db.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Parcel', 500, 9, ?)").run(Date.now()).lastInsertRowid);
  const c = await customer('Sovann', 'sov@gmail.com');
  const a = await admin();
  const steps = (h) => [...h.matchAll(/<li class="(\w*)"><span class="dot-n">[^<]*<\/span><span>([^<]+)<\/span>/g)].map((m) => `${m[2]}:${m[1] || '-'}`);
  const o = await buy(c, digi);
  let html = (await c.req(`/orders/${o}`)).html;
  assert.deepEqual(steps(html), ['Order placed:now', 'Paid:-', 'Received:-']);
  assert.match(html, /Waiting for your payment/);
  await setStatus(a, o, 'paid');
  html = (await c.req(`/orders/${o}`)).html;
  // the code came with the order, so there is nothing left to wait for
  assert.deepEqual(steps(html), ['Order placed:done', 'Paid:done', 'Received:now']);
  assert.match(html, /Paid\. Your code or link is ready below\./);
  // a product the shop sends by hand stays on "Paid" until the shop adds the code
  const manual = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, created_at) VALUES ('Manual', 500, 9, 1, 'topup', ?)").run(Date.now()).lastInsertRowid);
  await c.submit('/shop', '/cart/add', { product_id: String(manual), qty: '1' });
  const mr = await c.submit('/checkout', null, { name: 'Sov', phone: '012345678', contact: '@sov', account_id: 'P-1234', payment: 'aba' });
  const mo = Number(/\/orders\/(\d+)/.exec(mr.location)[1]);
  await setStatus(a, mo, 'paid');
  assert.deepEqual(steps((await c.req(`/orders/${mo}`)).html), ['Order placed:done', 'Paid:now', 'Received:-']);
  await a.submit(`/orders/${mo}`, `/admin/orders/${mo}/delivery`, { delivery_info: 'CODE-ABC-123' });
  const sent = (await c.req(`/orders/${mo}`)).html;
  assert.deepEqual(steps(sent), ['Order placed:done', 'Paid:done', 'Received:now']);
  assert.match(sent, /data-copy="CODE-ABC-123"/);
  await setStatus(a, o, 'delivered');
  assert.deepEqual(steps((await c.req(`/orders/${o}`)).html), ['Order placed:done', 'Paid:done', 'Received:now']);
  // a parcel has four steps
  await c.submit('/shop', '/cart/add', { product_id: String(parcel), qty: '1' });
  const r = await c.submit('/checkout', null, { name: 'Sovann', phone: '012345678', province: 'Kampot', address: 'Street 9, Kampot', payment: 'cod' });
  const o2 = Number(/\/orders\/(\d+)/.exec(r.location)[1]);
  assert.deepEqual(steps((await c.req(`/orders/${o2}`)).html), ['Order placed:now', 'Paid:-', 'On its way:-', 'Delivered:-']);
  await setStatus(a, o2, 'shipped');
  assert.match((await c.req(`/orders/${o2}`)).html, /Your order is on its way\./);
  // cancelled: no tracker, just the notice
  await setStatus(a, o2, 'cancelled');
  html = (await c.req(`/orders/${o2}`)).html;
  assert.doesNotMatch(html, /class="tracker"/); assert.match(html, /This order was cancelled\./);
});

test('the friendlier Cart and Orders pages are in Khmer too', async () => {
  fresh();
  const c = browser('km');
  await c.submit('/register', null, { name: 'Dara', email: 'kd@gmail.com', password: pw, confirm: pw });
  assert.match((await c.req('/cart')).html, /បន្ថែមការដាក់លុយហ្គេម/);
  assert.match((await c.req('/orders')).html, /នៅពេលអ្នកបញ្ជាទិញ/);
});

test('a paid order says the payment was received instead of asking for it again', async () => {
  fresh();
  const p = listProduct('Pay note', ['n-1']);
  const c = await customer('Bopha', 'bopha@gmail.com');
  const o = await buy(c, p);
  let html = (await c.req(`/orders/${o}`)).html;
  assert.match(html, /class="pay-box"/); assert.match(html, /Please send/);
  await setStatus(await admin(), o, 'paid');
  html = (await c.req(`/orders/${o}`)).html;
  assert.doesNotMatch(html, /class="pay-box"|Please send/);
  assert.match(html, /Payment received: ABA Pay \/ KHQR\./);
});

// ---------------------------------------------------------------- Log out lives in Account (customers) and More (admins)
test('the top bar has no email or Log out; customers find them in Account, admins in More', async () => {
  fresh();
  const c = await customer('Vuthy', 'vuthy@gmail.com');
  for (const p of ['/', '/shop', '/cart', '/orders', '/account']) {
    const html = (await c.req(p)).html;
    const header = html.match(/<header class="top">[\s\S]*?<\/header>/)[0];
    assert.doesNotMatch(header, /action="\/logout"|class="who"|vuthy@gmail\.com|Log out/, p);
  }
  const acct = (await c.req('/account')).html;
  assert.match(acct, /<form method="post" action="\/logout" class="logout-form">/);
  assert.match(acct, /vuthy@gmail\.com/); assert.match(acct, />Log out</);
  const a = await admin();
  for (const p of ['/admin', '/admin/orders', '/admin/more']) {
    const header = (await a.req(p)).html.match(/<header class="top">[\s\S]*?<\/header>/)[0];
    assert.doesNotMatch(header, /action="\/logout"|class="who"|boss@shop\.com|Log out/, p);
  }
  const more = (await a.req('/admin/more')).html;
  assert.match(more, /Signed in as boss@shop\.com/); assert.match(more, /· Owner</);
  assert.match(more, /<form method="post" action="\/logout" class="logout-form">/);
  // the guest header still has Sign up
  assert.match((await browser().req('/')).html, /href="\/register" class="btn small">Sign up/);
});

test('logging out from Account and from More both work', async () => {
  fresh();
  const c = await customer('Out', 'out@gmail.com');
  const r = await c.submit('/account', '/logout', {});
  assert.equal(r.location, '/');
  assert.equal((await c.req('/account')).location, '/login');
  const a = await admin();
  assert.equal((await a.submit('/admin/more', '/logout', {})).location, '/');
  assert.equal((await a.req('/admin')).location, '/login');
  // the Khmer wording
  const k = await admin('km');
  assert.match((await k.req('/admin/more')).html, /បានចូលគណនីជា boss@shop\.com/);
});

// ---------------------------------------------------------------- receiving the product
test('the product is at the top of a paid order, with Copy (and Open for links) and a how-to line; never before payment', async () => {
  fresh();
  const p = listProduct('Receive', ['https://example.com/redeem/abc', 'PLAIN-CODE-99'], 500);
  const c = await customer('Rec', 'rec@gmail.com');
  const o = await buy(c, p, { qty: 2 });
  let html = (await c.req(`/orders/${o}`)).html;
  assert.doesNotMatch(html, /data-copy|redeem\/abc|PLAIN-CODE-99/); // not before it is paid
  assert.match(html, /will appear here once your order is paid/);
  await setStatus(await admin(), o, 'paid');
  html = (await c.req(`/orders/${o}`)).html;
  assert.ok(html.indexOf('class="deliver-box"') > 0 && html.indexOf('class="deliver-box"') < html.indexOf('class="mini big"'), 'the product comes before the price lines');
  assert.match(html, /<button type="button" class="btn small" data-copy="https:\/\/example\.com\/redeem\/abc" data-done="Copied">Copy<\/button>/);
  assert.match(html, /<a class="btn ghost small" href="https:\/\/example\.com\/redeem\/abc" target="_blank" rel="noopener noreferrer">Open<\/a>/);
  assert.match(html, /data-copy="PLAIN-CODE-99"/);
  assert.equal((html.match(/>Open<\/a>/g) || []).length, 1); // only the real link can be opened
  assert.match(html, /How to use it: copy the code, or open the link/);
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /data-copy/); assert.match(js, /clipboard/);
  // someone else cannot see it
  assert.equal((await (await customer()).req(`/orders/${o}`)).status, 404);
  const k = browser('km');
  await k.submit('/register', null, { name: 'Kh', email: 'khrec@gmail.com', password: pw, confirm: pw });
  const q = listProduct('KhReceive', ['KH-CODE-1'], 100);
  const ko = await buy(k, q);
  await setStatus(await admin(), ko, 'paid');
  assert.match((await k.req(`/orders/${ko}`)).html, /ចម្លង/);
});
