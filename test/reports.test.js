// Daily Telegram report, bulk code upload, the profit chart and profit after discounts.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const pw = 'correct-horse-9';
let server, base, db, notifier;

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, khrRate: 4100,
    telegram: { token: '1:t', chatId: '-1', apiBase: 'http://127.0.0.1:9' } }); // never reached: nothing is sent here
  ({ notifier } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('c@shop.com', 'Dara', 'x', 1)").run();
});
after(() => { notifier.stop(); server.close(); });
beforeEach(() => {
  db.exec(`DELETE FROM telegram_queue; DELETE FROM activity_log; DELETE FROM stock_log; DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders;
    DELETE FROM stock_alerts; DELETE FROM products; DELETE FROM sessions;`);
});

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
const admin = async () => { const b = browser(); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const product = (name, { price = 1000, cost = 600, stock = 10, mode = 'count' } = {}) => Number(db.prepare(`INSERT INTO products (name, price_cents, cost_cents, stock, is_digital, product_type, delivery_mode, active, created_at)
  VALUES (?, ?, ?, ?, 1, 'link', ?, 1, 1)`).run(name, price, cost, stock, mode).lastInsertRowid);
// A paid order: 2 × the product, with every kind of discount.
const paidOrder = (p) => {
  const id = Number(db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate, ship_name, ship_phone, ship_province, ship_address,
    fee_cents, discount_cents, bundle_cents, loyalty_cents, created_at, paid_at) VALUES (2, 'paid', 'wallet', 2000, 0, 1700, 4100, 'x', 'x', '', '', 50, 100, 150, 50, ?, ?)`).run(Date.now(), Date.now()).lastInsertRowid);
  db.prepare("INSERT INTO order_items (order_id, product_id, name, unit_price_cents, cost_cents, qty) VALUES (?, ?, 'Gift card', 1000, 600, 2)").run(id, p);
  return id;
};

test('net profit takes off coupons, bundle deals and member discounts; the chart can show profit', async () => {
  paidOrder(product('Gift card'));
  const a = await admin();
  const dash = (await a.req('/admin')).html;
  // 2 × (10.00 - 6.00) = 8.00, minus fee 0.50, minus discounts 1.00 + 1.50 + 0.50 = 4.50
  assert.match(dash, /<span class="stat-n">\$4\.50<\/span><span class="stat-l">Net profit<\/span>/);
  assert.match(dash, /Sales over time/); assert.match(dash, /href="\/admin\?chart=profit"/);
  const prof = (await a.req('/admin?range=30d&chart=profit')).html;
  assert.match(prof, /Net profit over time<\/h2><strong>\$4\.50<\/strong>/);
  assert.match(prof, /class="chart-tab on" href="\/admin\?range=30d&chart=profit"/);
});

test('the daily Telegram summary has net profit, the top sellers and what is running low', () => {
  const p = product('Gift card'); product('Netflix', { stock: 0 });
  paidOrder(p);
  const { text } = notifier.summaryText();
  assert.match(text, /Net profit: <b>4\.50 USD<\/b>/);
  assert.match(text, /Discounts given: <b>3\.00 USD<\/b>/);
  assert.match(text, /Top sellers<\/b>\n1\. Gift card × 2/);
  assert.match(text, /Out of stock \(1\)<\/b>\n• Netflix/);
  assert.match(text, /Total customers: <b>1<\/b>/);
  assert.match(text, /Paid, to send or ship: <b>\d+<\/b>/);
});

test('bulk upload: codes for several products at once, by name, number or Excel paste; a bad line adds nothing', async () => {
  const n = product('Netflix Premium', { stock: 0, mode: 'items' });
  const s = product('Steam $10', { stock: 0, mode: 'items' });
  product('Physical thing'); // not a list product: cannot be targeted
  const a = await admin();
  const page = (await a.req('/admin/inventory/upload')).html;
  assert.match(page, /Netflix Premium/); assert.doesNotMatch(page, /Physical thing/);
  assert.match((await a.req('/admin/inventory')).html, /href="\/admin\/inventory\/upload"/);
  // one unknown product: nothing at all is added
  const bad = await a.submit('/admin/inventory/upload', '/admin/inventory/upload', { items: 'Netflix Premium, A1\nNope, B1' });
  assert.equal(bad.status, 400); assert.match(bad.html, /Line 2: the product was not found/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_items').get().n, 0);
  const items = [
    'product,code,expiry',                  // a title line is skipped
    'netflix premium, user1@mail.com:pw1',  // name, any case
    `${n}, user2@mail.com:pw2, 2099-12-31`, // number, with an expiry date
    `Steam $10\tAAAA-BBBB\t2099-01-31`,     // pasted from Excel (tabs)
    'Steam $10, CCCC-DDDD',
    'Steam $10, CCCC-DDDD',                 // duplicate
  ].join('\n');
  const ok = await a.submit('/admin/inventory/upload', '/admin/inventory/upload', { items });
  assert.equal(ok.status, 200); assert.match(ok.html, /2 added/);
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(n).stock, 2);
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(s).stock, 2);
  assert.ok(db.prepare("SELECT expires_at FROM stock_items WHERE value = 'AAAA-BBBB'").get().expires_at > Date.now());
  assert.ok(db.prepare("SELECT expires_at FROM stock_items WHERE value = 'user2@mail.com:pw2'").get().expires_at > Date.now());
  // sending it again adds nothing new
  const again = await a.submit('/admin/inventory/upload', '/admin/inventory/upload', { items });
  assert.match(again.html, /0 added · 2 already there/);
});
