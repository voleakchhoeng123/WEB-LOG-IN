// New-order and top-up messages on Telegram, and the automatic cancelling of unpaid orders.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const pw = 'correct-horse-9';
const HOUR = 3600 * 1000;
let fake, sent, mode, server, base, db, notifier, expireUnpaid;

before(async () => {
  sent = []; mode = 'ok';
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      sent.push(JSON.parse(body || '{}').text);
      res.setHeader('content-type', 'application/json');
      if (mode === 'down') { res.statusCode = 500; return res.end(JSON.stringify({ ok: false, description: 'down' })); }
      res.end(JSON.stringify({ ok: true, result: {} }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, payments: { aba: 'ABA 000 111 222' },
    telegram: { token: '123:token', chatId: '-100', apiBase: `http://127.0.0.1:${fake.address().port}` } });
  ({ notifier, expireUnpaid } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
});
after(() => { notifier.stop(); server.close(); fake.close(); });
beforeEach(async () => {
  await notifier.idle(); mode = 'ok'; await notifier.testMessage(); sent.length = 0; // a good send ends any waiting period
  db.exec(`DELETE FROM telegram_queue; DELETE FROM stock_alerts; DELETE FROM activity_log; DELETE FROM wallet_log; DELETE FROM topup_requests;
    DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM sessions; DELETE FROM users WHERE is_admin = 0;
    DELETE FROM settings WHERE key NOT IN ('orders.expire_since');
    UPDATE settings SET value = '0' WHERE key = 'orders.expire_since';`);
});

function browser(lang = 'en') {
  const jar = new Map([['lang', lang]]);
  async function req(p, { method = 'GET', form } = {}) {
    const res = await fetch(base + p, { method, redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form && new URLSearchParams(form) });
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
const buyer = async (lang) => {
  const b = browser(lang);
  await b.submit('/register', null, { name: 'Sok Secret', email: 'buyer@gmail.com', password: pw, confirm: pw });
  return b;
};
const waitFor = async (cond, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 15)); } return cond(); };

// A product sold from a list of codes, and a purchase of one of them.
function codes(n = 9, name = 'Code pack') {
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES (?, 500, ?, 1, 'link', 'items', ?)").run(name, n, Date.now()).lastInsertRowid);
  for (let i = 1; i <= n; i++) db.prepare('INSERT INTO stock_items (product_id, value, created_at) VALUES (?, ?, ?)').run(id, `${name}-${i}`, Date.now());
  return id;
}
async function buy(b, id, payment = 'aba') {
  await b.submit('/shop', '/cart/add', { product_id: String(id), qty: '1' });
  const r = await b.submit('/checkout', null, { name: 'Sok Secret', phone: '096555111', contact: '@sok_secret', province: 'Phnom Penh', address: 'Secret street 5', payment });
  assert.match(r.location || '', /^\/orders\/\d+$/);
  return Number(r.location.split('/')[2]);
}
const order = (id) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
const stockOf = (id) => db.prepare('SELECT stock FROM products WHERE id = ?').get(id).stock;
const age = (id, hours) => db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(Date.now() - hours * HOUR, id);
const orderMessages = () => sent.filter((x) => /New order/.test(x));
const queued = () => db.prepare('SELECT COUNT(*) AS n FROM telegram_queue').get().n;

// ---------------------------------------------------------------- messages
test('a new order is announced with who bought, the products, total and payment, but never the codes or the address', async () => {
  const id = codes(); const b = await buyer();
  const oid = await buy(b, id);
  assert.ok(await waitFor(() => orderMessages().length === 1 && queued() === 0));
  const m = orderMessages()[0];
  assert.match(m, /New order<\/b> · order #\d{5}: \$5\.00/);
  assert.match(m, /👤 Sok Secret · buyer@gmail\.com/); assert.match(m, /📞 096555111 · @sok_secret/);
  assert.match(m, /• Code pack × 1 · \$5\.00/);
  assert.match(m, /ABA.*waiting for payment/);
  for (const secret of ['Secret street', 'Code pack-1']) assert.ok(!sent.join('\n').includes(secret), secret);
  await notifier.scan(); assert.equal(orderMessages().length, 1); // once only
  assert.ok(oid);
});

test('a top-up request is announced with who asked and the reference they typed, so the shop can match the payment', async () => {
  const b = await buyer();
  await b.submit('/wallet', '/wallet/topup', { amount: '10', method: 'aba', reference: 'SECRET-REF-42' });
  assert.ok(await waitFor(() => sent.some((x) => /Top-up request/.test(x))));
  const m = sent.find((x) => /Top-up request/.test(x));
  assert.match(m, /\$10\.00/); assert.match(m, /approve/);
  assert.match(m, /Ref <code>SECRET-REF-42<\/code>/); assert.match(m, /👤 Sok Secret · buyer@gmail\.com/);
});

test('if Telegram is down the message waits and goes out later; entries older than a day are dropped', async () => {
  const id = codes(); const b = await buyer();
  mode = 'down';
  await buy(b, id);
  await waitFor(() => sent.length >= 1); await notifier.idle();
  assert.equal(queued(), 1);
  sent.length = 0; mode = 'ok';
  await notifier.testMessage(); await notifier.scan();
  assert.equal(orderMessages().length, 1); assert.equal(queued(), 0);
  db.prepare("INSERT INTO telegram_queue (kind, ref_id, created_at) VALUES ('order', 1, ?)").run(Date.now() - 25 * HOUR);
  await notifier.scan(); assert.equal(queued(), 0); assert.equal(orderMessages().length, 1);
});

test('each kind can be switched off on the Notifications page', async () => {
  const id = codes(); const b = await buyer(); const a = await admin();
  await a.submit('/admin/notifications', null, { enabled: '1', threshold: '5', topups: '1' }); // "new order" not ticked
  await buy(b, id);
  await b.submit('/wallet', '/wallet/topup', { amount: '10', method: 'aba', reference: 'abc' });
  assert.ok(await waitFor(() => sent.some((x) => /Top-up request/.test(x))));
  assert.equal(orderMessages().length, 0); assert.equal(queued(), 0);
  const page = (await a.req('/admin/notifications')).html;
  assert.match(page, /Send a message for each new order/);
  assert.doesNotMatch(page, /name="orders" value="1" checked/); assert.match(page, /name="topups" value="1" checked/);
});

// ---------------------------------------------------------------- unpaid orders
test('an unpaid order is cancelled after 24 hours: stock goes back, and the customer and shop are told', async () => {
  const id = codes(3); const b = await buyer();
  const oid = await buy(b, id);
  assert.equal(stockOf(id), 2);
  assert.match((await b.req(`/orders/${oid}`)).html, /Please pay before /);
  age(oid, 23); assert.equal(expireUnpaid(), 0); assert.equal(order(oid).status, 'pending');
  age(oid, 25); sent.length = 0;
  assert.equal(expireUnpaid(), 1);
  assert.equal(order(oid).status, 'cancelled'); assert.equal(stockOf(id), 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_items WHERE order_id IS NOT NULL').get().n, 0);
  assert.ok(await waitFor(() => sent.some((x) => /was cancelled: not paid in time/.test(x))));
  assert.match((await b.req(`/orders/${oid}`)).html, /cancelled because it was not paid in time/);
  assert.match((await (await admin()).req('/admin/activity?group=orders')).html, /was cancelled automatically/);
  assert.equal(expireUnpaid(), 0); assert.equal(stockOf(id), 3); // never twice
});

test('just opening a page cancels what is overdue', async () => {
  const id = codes(3); const b = await buyer(); const oid = await buy(b, id);
  age(oid, 30);
  await browser().req('/shop');
  assert.equal(order(oid).status, 'cancelled');
});

test('paid, cash on delivery, balance, started and older orders are never cancelled', async () => {
  const id = codes(9);
  const parcel = Number(db.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Parcel', 500, 9, ?)").run(Date.now()).lastInsertRowid);
  const b = await buyer();
  const cod = await buy(b, parcel, 'cod');
  const paid = await buy(b, id); db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(paid);
  const started = await buy(b, id); db.prepare("UPDATE orders SET delivery_info = 'here' WHERE id = ?").run(started);
  const wallet = await buy(b, id); db.prepare("UPDATE orders SET payment_method = 'wallet' WHERE id = ?").run(wallet);
  const old = await buy(b, id);
  for (const o of [cod, paid, started, wallet]) age(o, 48);
  age(old, 48); db.prepare("UPDATE settings SET value = ? WHERE key = 'orders.expire_since'").run(String(Date.now() - HOUR)); // placed before the rule was on
  assert.equal(expireUnpaid(), 0);
  for (const o of [cod, started, wallet, old]) assert.equal(order(o).status, 'pending', String(o));
  assert.equal(order(paid).status, 'paid');
  assert.doesNotMatch((await b.req(`/orders/${cod}`)).html, /Please pay before /);
});

test('the time limit is set on the Payments page; switching it on again spares earlier orders', async () => {
  const id = codes(5); const b = await buyer(); const a = await admin();
  await a.submit('/admin/payments', '/admin/payments/expiry', { hours: '2' }); // box not ticked: off
  const oid = await buy(b, id); age(oid, 5);
  assert.equal(expireUnpaid(), 0);
  await a.submit('/admin/payments', '/admin/payments/expiry', { enabled: '1', hours: '2' });
  assert.equal(expireUnpaid(), 0, 'placed while it was off');
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'orders.expire_since'").run();
  assert.equal(expireUnpaid(), 1);
  for (const bad of ['0', '169', 'abc', '', '1.5']) {
    const r = await a.submit('/admin/payments', '/admin/payments/expiry', { enabled: '1', hours: bad });
    assert.equal(r.status, 400, bad); assert.match(r.html, /whole number of hours from 1 to 168/);
  }
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'orders.expire_hours'").get().value, '2');
  const km = browser('km'); await km.submit('/login', null, { email: 'boss@shop.com', password: pw });
  assert.match((await km.req('/admin/payments')).html, /ការបញ្ជាទិញមិនទាន់បង់ប្រាក់/);
});

test('customers cannot change the time limit', async () => {
  const b = await buyer();
  const r = await b.submit('/wallet', '/admin/payments/expiry', { hours: '1' });
  assert.equal(r.status, 403);
});
