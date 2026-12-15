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
      if (/sendMessage$/.test(req.url)) return res.end(JSON.stringify({ ok: true, result: {} })); // the fake Telegram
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
  db.exec(`DELETE FROM stock_alerts; DELETE FROM notices; DELETE FROM telegram_queue; DELETE FROM wallet_log; DELETE FROM topup_requests; DELETE FROM activity_log; DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products;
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
const telegramTexts = () => calls.filter((c) => /sendMessage$/.test(c.path)).map((c) => c.body.text);
const pay = (o, extra = {}) => paidMd5.set(o.khqr_md5, { hash: 'abc123', fromAccountId: 'dara@wing', toAccountId: ACCOUNT, currency: 'USD', amount: (o.total_cents ?? o.amount_cents) / 100, ...extra }); // an order or a top-up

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

test('a payment of the wrong amount, currency or account is not accepted, but flagged and reported once', async () => {
  const b = await buyer();
  for (const [extra, why] of [[{ amount: 5.49 }, /5\.49 USD, but \$5\.50 was due/], [{ currency: 'KHR' }, /KHR/], [{ toAccountId: 'someone@else' }, /paid to someone@else/]]) {
    const id = await buyKhqr(b);
    pay(order(id), extra);
    db.prepare('UPDATE orders SET khqr_checked_at = NULL WHERE id = ?').run(id);
    await checkKhqr();
    assert.equal(order(id).status, 'pending', JSON.stringify(extra));
    assert.match(order(id).khqr_problem, why);
    await notifier.idle(); await notifier.scan();
    assert.ok(telegramTexts().some((x) => x.includes('Check the KHQR payment for order') && why.test(x)));
    const n = calls.length; await checkKhqr(); assert.equal(calls.length, n, 'a flagged order is not asked about again');
    assert.match((await b.req(`/orders/${id}`)).html, /needs a quick check by the shop/);
  }
  const a = browser(); await a.submit('/login', null, { email: 'boss@shop.com', password: pw });
  assert.match((await a.req(`/orders/${db.prepare('SELECT MAX(id) AS id FROM orders').get().id}`)).html, /This KHQR payment needs checking/);
});

// ---------------------------------------------------------------- top-ups
const topupKhqr = async (b, amount = '10') => {
  const r = await b.submit('/wallet', '/wallet/topup', { amount, method: 'khqr', reference: '' });
  assert.match(r.location || '', /^\/wallet#pay-\d+$/);
  return Number(r.location.split('-')[1]);
};
const topup = (id) => db.prepare('SELECT * FROM topup_requests WHERE id = ?').get(id);
const balance = () => db.prepare("SELECT balance_cents FROM users WHERE email = 'buyer@gmail.com'").get().balance_cents;

test('a KHQR top-up shows a QR for the amount and is credited by itself once paid, bonus included', async () => {
  const b = await buyer();
  const page0 = (await b.req('/wallet')).html;
  assert.match(page0, /name="method" value="khqr" checked/); assert.match(page0, /Instant: added to your balance by itself/); assert.match(page0, /Get my QR code/);
  const id = await topupKhqr(b);
  const r = topup(id);
  assert.equal(parse(r.khqr)['54'], '10.00'); assert.deepEqual(parse(parse(r.khqr)['62']), { '01': r.reference });
  const page = (await b.req('/wallet')).html;
  assert.match(page, /<svg[^>]*viewBox/); assert.match(page, new RegExp(`data-pay-poll="/wallet/requests/${id}/payment-status"`));
  await notifier.idle(); await notifier.scan();
  assert.ok(telegramTexts().some((x) => /Top-up request #\d+<\/b>[\s\S]*waiting for the customer to scan/.test(x)), 'the shop is told about the new KHQR top-up');
  pay(r);
  db.prepare('UPDATE topup_requests SET khqr_checked_at = NULL WHERE id = ?').run(id);
  assert.equal(JSON.parse((await b.req(`/wallet/requests/${id}/payment-status`)).html).status, 'approved');
  assert.equal(balance(), 1050); // $10 + 5% bonus
  assert.equal(topup(id).bakong_hash, 'abc123');
  await notifier.idle(); await notifier.scan();
  assert.ok(telegramTexts().some((x) => /Top-up #\d+ successful<\/b>: \$10\.00 \+ \$0\.50 bonus[\s\S]*Paid by KHQR, confirmed by Bakong[\s\S]*Balance now \$10\.50/.test(x)));
  assert.match((await b.req('/account')).html, /\$10\.50 was added to your balance/);
  db.prepare('UPDATE topup_requests SET khqr_checked_at = NULL WHERE id = ?').run(id);
  await checkKhqr(); assert.equal(balance(), 1050, 'never credited twice');
});

test('a top-up paid with the wrong amount is flagged for the shop, not credited', async () => {
  const b = await buyer(); const id = await topupKhqr(b, '20');
  pay(topup(id), { amount: 2 });
  db.prepare('UPDATE topup_requests SET khqr_checked_at = NULL WHERE id = ?').run(id);
  await checkKhqr();
  assert.equal(topup(id).status, 'pending'); assert.equal(balance(), 0); assert.match(topup(id).khqr_problem, /2 USD, but \$20\.00 was due/);
  assert.match((await b.req('/wallet')).html, /needs a quick check by the shop/);
  const a = browser(); await a.submit('/login', null, { email: 'boss@shop.com', password: pw });
  assert.match((await a.req('/admin/payments')).html, /⚠️ Bakong shows 2 USD/);
  await notifier.idle(); await notifier.scan();
  assert.ok(telegramTexts().some((x) => /Check the KHQR payment for top-up #\d+/.test(x)));
});

test('a top-up QR nobody paid is closed an hour after it ran out, so it stops counting as waiting', async () => {
  const b = await buyer(); const id = await topupKhqr(b);
  db.prepare('UPDATE topup_requests SET khqr_expires = ? WHERE id = ?').run(Date.now() - 61 * 60 * 1000, id);
  await checkKhqr();
  assert.equal(topup(id).status, 'cancelled');
  assert.equal(JSON.parse((await b.req(`/wallet/requests/${id}/payment-status`)).html).status, 'cancelled');
  assert.equal((await browser().req(`/wallet/requests/${id}/payment-status`)).status, 302);
});

test('only one unpaid top-up QR at a time: asking again goes back to it; after paying or cancelling a new one can be made', async () => {
  const b = await buyer(); const id = await topupKhqr(b);
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM topup_requests WHERE method = 'khqr'").get().n;
  assert.equal(await topupKhqr(b, '20'), id, 'the same QR again'); assert.equal(await topupKhqr(b), id);
  assert.equal(count(), 1);
  const page = (await b.req('/wallet')).html;
  assert.match(page, /You already have a QR code waiting/); assert.match(page, new RegExp(`href="#pay-${id}">Go to my QR code`)); assert.doesNotMatch(page, /Get my QR code/);
  await b.submit('/wallet', `/wallet/requests/${id}/cancel`, {});
  const second = await topupKhqr(b, '5');
  assert.notEqual(second, id); assert.equal(count(), 2);
  pay(topup(second)); db.prepare('UPDATE topup_requests SET khqr_checked_at = NULL WHERE id = ?').run(second);
  await checkKhqr(); assert.equal(topup(second).status, 'approved');
  assert.notEqual(await topupKhqr(b, '5'), second, 'paid: a new QR is allowed');
  assert.match((await b.req('/wallet')).html, /Get my QR code|Go to my QR code/);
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
  // the shop is told once, on Telegram and on the Payments page; the token never appears
  await notifier.idle(); await notifier.scan();
  const tg = telegramTexts().filter((x) => /Bakong refused the KHQR token/.test(x));
  assert.equal(tg.length, 1); assert.doesNotMatch(tg[0], /SECRET-token/);
  const a = browser(); await a.submit('/login', null, { email: 'boss@shop.com', password: pw });
  const pay = (await a.req('/admin/payments')).html;
  assert.match(pay, /Token refused/); assert.doesNotMatch(pay, /SECRET-token/);
  answer = 'ok'; db.prepare('UPDATE orders SET khqr_checked_at = NULL WHERE id = ?').run(id);
  await b.req(`/orders/${id}/payment-status`);                       // a good answer clears it
  assert.match((await a.req('/admin/payments')).html, /Confirmed automatically/);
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
