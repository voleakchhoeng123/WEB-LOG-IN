// Bakong KHQR: the QR text, the checkout, and automatic confirmation against a fake Bakong server.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const { buildKhqr, crc16, md5 } = require('../src/khqr');

const pw = 'correct-horse-9';
const TOKEN = 'bakong-SECRET-token';
const ACCOUNT = 'sellingkh@aclb';
let fake, paidMd5, answer, calls, server, base, db, checkKhqr, notifier;

// Reads a KHQR string back into { tag: value } (one level).
function parse(s) {
  const out = {}; let i = 0;
  while (i < s.length) { const tag = s.slice(i, i + 2); const n = Number(s.slice(i + 2, i + 4)); out[tag] = s.slice(i + 4, i + 4 + n); i += 4 + n; }
  return out;
}

before(async () => {
  calls = []; paidMd5 = new Map(); answer = 'ok';
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') });
      res.setHeader('content-type', 'application/json');
      if (answer === 'unauthorized') { res.statusCode = 401; return res.end(JSON.stringify({ responseCode: 1, responseMessage: `bad token ${TOKEN}` })); }
      const tx = paidMd5.get(JSON.parse(body || '{}').md5);
      res.end(JSON.stringify(tx ? { responseCode: 0, responseMessage: 'Success', data: tx } : { responseCode: 1, responseMessage: 'Transaction could not be found', data: null }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false,
    bakongToken: TOKEN, bakongApi: `http://127.0.0.1:${fake.address().port}`,
    telegram: { token: '1:t', chatId: '-1', apiBase: `http://127.0.0.1:${fake.address().port}` } });
  ({ checkKhqr, notifier } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
});
after(() => { notifier.stop(); server.close(); fake.close(); });
beforeEach(async () => {
  await notifier.idle();
  calls.length = 0; paidMd5.clear(); answer = 'ok';
  db.exec(`DELETE FROM notices; DELETE FROM telegram_queue; DELETE FROM activity_log; DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products;
    DELETE FROM sessions; DELETE FROM users WHERE is_admin = 0; DELETE FROM settings WHERE key LIKE 'khqr.%';`);
  for (const [k, v] of [['khqr.enabled', '1'], ['khqr.account', ACCOUNT], ['khqr.name', 'SELLING KH'], ['khqr.city', 'Phnom Penh']]) {
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 1)').run(k, v);
  }
});

function browser() {
  const jar = new Map([['lang', 'en']]);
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
const buyer = async () => { const b = browser(); await b.submit('/register', null, { name: 'Dara', email: 'buyer@gmail.com', password: pw, confirm: pw }); return b; };
function codes() {
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES ('Code pack', 550, 3, 1, 'link', 'items', ?)").run(Date.now()).lastInsertRowid);
  for (let i = 1; i <= 3; i++) db.prepare('INSERT INTO stock_items (product_id, value, created_at) VALUES (?, ?, ?)').run(id, `CODE-${i}`, Date.now());
  return id;
}
async function buyKhqr(b) {
  await b.submit('/shop', '/cart/add', { product_id: String(codes()), qty: '1' });
  const r = await b.submit('/checkout', null, { name: 'Dara', phone: '096555111', contact: '@dara', payment: 'khqr' });
  assert.match(r.location || '', /^\/orders\/\d+$/);
  return Number(r.location.split('/')[2]);
}
const order = (id) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
const pay = (o, extra = {}) => paidMd5.set(o.khqr_md5, { hash: 'abc123', fromAccountId: 'dara@wing', toAccountId: ACCOUNT, currency: 'USD', amount: o.total_cents / 100, ...extra });

// ---------------------------------------------------------------- the QR text
test('the CRC is CRC-16/CCITT-FALSE', () => {
  assert.equal(crc16('123456789'), '29B1');
});

test('the KHQR text has the account, amount in dollars, order number, expiry and a valid checksum', () => {
  const s = buildKhqr({ accountId: ACCOUNT, name: 'SELLING KH', city: 'Phnom Penh', cents: 1250, bill: '#00042', now: 1_700_000_000_000 });
  const f = parse(s);
  assert.equal(f['00'], '01'); assert.equal(f['01'], '12');
  assert.deepEqual(parse(f['29']), { '00': ACCOUNT });
  assert.equal(f['53'], '840'); assert.equal(f['54'], '12.50'); assert.equal(f['58'], 'KH');
  assert.equal(f['59'], 'SELLING KH'); assert.equal(f['60'], 'Phnom Penh');
  assert.deepEqual(parse(f['62']), { '01': '#00042' });
  assert.deepEqual(parse(f['99']), { '00': '1700000000000', '01': String(1_700_000_000_000 + 15 * 60 * 1000) });
  assert.equal(f['63'], crc16(s.slice(0, -4)));
  assert.ok(s.slice(0, -8).endsWith(f['99']));
  // names a bank app cannot show are cleaned up, and kept short
  assert.equal(parse(buildKhqr({ accountId: ACCOUNT, name: 'ហាង Café SELLING KH ExtraLong', cents: 100, bill: '1' }))['59'], 'Cafe SELLING KH ExtraLong');
});

// ---------------------------------------------------------------- checkout and confirmation
test('KHQR is offered first at checkout and the order page shows a QR for the exact amount', async () => {
  const b = await buyer();
  await b.submit('/shop', '/cart/add', { product_id: String(codes()), qty: '1' });
  const checkout = (await b.req('/checkout')).html;
  assert.equal([...checkout.matchAll(/name="payment" value="(\w+)"/g)].map((x) => x[1]).filter((m) => m !== 'wallet')[0], 'khqr'); // first after the balance
  const r = await b.submit('/checkout', null, { name: 'Dara', phone: '096555111', contact: '@dara', payment: 'khqr' });
  const id = Number(r.location.split('/')[2]);
  const o = order(id);
  assert.equal(parse(o.khqr)['54'], '5.50'); assert.equal(o.khqr_md5, md5(o.khqr));
  const page = (await b.req(`/orders/${id}`)).html;
  assert.match(page, /<svg[^>]*viewBox/); assert.match(page, /data-pay-poll="\/orders\/\d+\/payment-status"/);
  assert.match(page, /Waiting for your payment/);
});

test('once Bakong shows the payment, the order is paid by itself, the customer is told and the code is shown', async () => {
  const b = await buyer(); const id = await buyKhqr(b);
  let s = JSON.parse((await b.req(`/orders/${id}/payment-status`)).html);
  assert.equal(s.status, 'pending');
  assert.equal(calls.at(-1).path, '/v1/check_transaction_by_md5'); assert.equal(calls.at(-1).auth, `Bearer ${TOKEN}`);
  assert.equal(calls.at(-1).body.md5, order(id).khqr_md5);
  pay(order(id));
  db.prepare('UPDATE orders SET khqr_checked_at = 0 WHERE id = ?').run(id);
  s = JSON.parse((await b.req(`/orders/${id}/payment-status`)).html);
  assert.equal(s.status, 'paid');
  const o = order(id); assert.ok(o.paid_at); assert.equal(o.bakong_hash, 'abc123'); assert.equal(o.paid_by, null);
  const page = (await b.req(`/orders/${id}`)).html;
  assert.match(page, /CODE-1/); assert.doesNotMatch(page, /data-pay-poll/);
  assert.equal(db.prepare("SELECT kind FROM notices").get().kind, 'order.ready');
  const a = browser(); await a.submit('/login', null, { email: 'boss@shop.com', password: pw });
  assert.match((await a.req('/admin/activity?group=orders')).html, /was paid by KHQR \(confirmed by Bakong\)/);
});

test('the background check pays waiting orders; asks at most every few seconds', async () => {
  const b = await buyer(); const id = await buyKhqr(b);
  pay(order(id));
  db.prepare('UPDATE orders SET khqr_checked_at = NULL WHERE id = ?').run(id);
  assert.equal(await checkKhqr(), 1);
  assert.equal(order(id).status, 'paid');
  const before = calls.length; assert.equal(await checkKhqr(), 0); assert.equal(calls.length, before); // nothing waiting
  const id2 = await buyKhqr(b); await b.req(`/orders/${id2}/payment-status`); const n = calls.length;
  await b.req(`/orders/${id2}/payment-status`); assert.equal(calls.length, n);                        // asked a moment ago
});

test('a payment of the wrong amount, currency or account is not accepted automatically', async () => {
  const b = await buyer();
  for (const extra of [{ amount: 5.49 }, { currency: 'KHR' }, { toAccountId: 'someone@else' }]) {
    const id = await buyKhqr(b);
    pay(order(id), extra);
    db.prepare('UPDATE orders SET khqr_checked_at = NULL WHERE id = ?').run(id);
    await checkKhqr();
    assert.equal(order(id).status, 'pending', JSON.stringify(extra));
  }
});

test('an expired QR is replaced by a new one; a refused token is never shown', async () => {
  const b = await buyer(); const id = await buyKhqr(b);
  const old = order(id).khqr_md5;
  db.prepare('UPDATE orders SET khqr_expires = ? WHERE id = ?').run(Date.now() - 1000, id);
  assert.equal(JSON.parse((await b.req(`/orders/${id}/payment-status`)).html).expired, true);
  await b.req(`/orders/${id}`);
  assert.notEqual(order(id).khqr_md5, old); assert.ok(order(id).khqr_expires > Date.now());
  answer = 'unauthorized';
  db.prepare('UPDATE orders SET khqr_checked_at = NULL WHERE id = ?').run(id);
  const r = await b.req(`/orders/${id}/payment-status`);
  assert.equal(JSON.parse(r.html).status, 'pending'); assert.doesNotMatch(r.html, /SECRET/);
  assert.equal((await browser().req(`/orders/${id}/payment-status`)).status, 302); // not signed in
});

test('KHQR is set up on the Payments page, with checks; switched off it is not offered', async () => {
  const a = browser(); await a.submit('/login', null, { email: 'boss@shop.com', password: pw });
  const page = (await a.req('/admin/payments')).html;
  assert.match(page, /Bakong KHQR/); assert.match(page, /Confirmed automatically/); assert.doesNotMatch(page, /SECRET-token/);
  for (const bad of [{ account: 'no-at-sign' }, { name: 'ហាង' }, { city: '' }]) {
    const r = await a.submit('/admin/payments', '/admin/payments/khqr', { enabled: '1', account: ACCOUNT, name: 'SELLING KH', city: 'Phnom Penh', ...bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  await a.submit('/admin/payments', '/admin/payments/khqr', { account: ACCOUNT, name: 'SELLING KH', city: 'Phnom Penh' }); // not ticked: off
  const b = await buyer();
  await b.submit('/shop', '/cart/add', { product_id: String(codes()), qty: '1' });
  assert.doesNotMatch((await b.req('/checkout')).html, /value="khqr"/);
  const r = await b.submit('/checkout', null, { name: 'Dara', phone: '096555111', contact: '@dara', payment: 'khqr' });
  assert.equal(r.status, 400);
});
