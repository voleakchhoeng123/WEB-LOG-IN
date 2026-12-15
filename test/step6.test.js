// Step 6: KHQR in riel, and giving a cancelled paid order's money back to the customer's balance.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const { buildKhqr, rielOf, crc16 } = require('../src/khqr');

const pw = 'correct-horse-9';
const ACCOUNT = 'sellingkh@aclb';
let fake, paidMd5, server, base, db, notifier;
const tgSent = [];

function parse(s) {
  const out = {}; let i = 0;
  while (i < s.length) { const tag = s.slice(i, i + 2); const n = Number(s.slice(i + 2, i + 4)); out[tag] = s.slice(i + 4, i + 4 + n); i += 4 + n; }
  return out;
}

before(async () => {
  paidMd5 = new Map();
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (/sendMessage$/.test(req.url)) { tgSent.push(JSON.parse(body || '{}').text); return res.end(JSON.stringify({ ok: true, result: {} })); }
      const tx = paidMd5.get(JSON.parse(body || '{}').md5);
      res.end(JSON.stringify(tx ? { responseCode: 0, data: tx } : { responseCode: 1, data: null }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, khrRate: 4100,
    bakongToken: 'tok', bakongApi: `http://127.0.0.1:${fake.address().port}`,
    telegram: { token: '1:t', chatId: '-1', apiBase: `http://127.0.0.1:${fake.address().port}` } });
  ({ notifier } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
});
after(() => { notifier.stop(); server.close(); fake.close(); });
beforeEach(async () => {
  await notifier.idle();
  paidMd5.clear();
  db.exec(`DELETE FROM stock_alerts; DELETE FROM notices; DELETE FROM telegram_queue; DELETE FROM wallet_log; DELETE FROM topup_requests; DELETE FROM activity_log; DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products;
    DELETE FROM sessions; DELETE FROM users WHERE is_admin = 0; DELETE FROM settings WHERE key LIKE 'khqr.%';`);
  for (const [k, v] of [['khqr.enabled', '1'], ['khqr.account', ACCOUNT], ['khqr.name', 'SELLING KH'], ['khqr.city', 'Phnom Penh'], ['khqr.currency', 'KHR']]) {
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 1)').run(k, v);
  }
});

function browser() {
  const jar = new Map([['lang', 'en']]);
  async function req(p, { method = 'GET', form, body } = {}) {
    const res = await fetch(base + p, { method, redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form ? new URLSearchParams(form) : body });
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
const boss = async () => { const a = browser(); await a.submit('/login', null, { email: 'boss@shop.com', password: pw }); return a; };
function codes() {
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES ('Code pack', 550, 3, 1, 'link', 'items', ?)").run(Date.now()).lastInsertRowid);
  for (let i = 1; i <= 3; i++) db.prepare('INSERT INTO stock_items (product_id, value, created_at) VALUES (?, ?, ?)').run(id, `CODE-${i}`, Date.now());
  return id;
}
async function buyKhqr(b) {
  await b.submit('/shop', '/cart/add', { product_id: String(codes()), qty: '1' });
  const r = await b.submit('/checkout', null, { name: 'Dara', phone: '096555111', contact: '@dara', payment: 'khqr' });
  return Number(r.location.split('/')[2]);
}
const order = (id) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
const balance = () => db.prepare("SELECT balance_cents FROM users WHERE email = 'buyer@gmail.com'").get().balance_cents;
const recheck = (id) => db.prepare('UPDATE orders SET khqr_checked_at = 0 WHERE id = ?').run(id);

// ---------------------------------------------------------------- riel QR
test('a riel KHQR uses currency 116 and a whole riel amount, rounded to 100', () => {
  assert.equal(rielOf(550, 4100), 22600); assert.equal(rielOf(1000, 4100), 41000); assert.equal(rielOf(1, 4100), 0);
  const s = buildKhqr({ accountId: ACCOUNT, name: 'SELLING KH', cents: 550, riel: 22600, bill: '#00001', now: 1 });
  const f = parse(s);
  assert.equal(f['53'], '116'); assert.equal(f['54'], '22600'); assert.equal(f['63'], crc16(s.slice(0, -4)));
});

test('with riel chosen, the order QR asks for riel and the page shows both amounts', async () => {
  const b = await buyer(); const id = await buyKhqr(b);
  const o = order(id);
  assert.equal(o.khqr_riel, 22600); assert.equal(parse(o.khqr)['53'], '116'); assert.equal(parse(o.khqr)['54'], '22600');
  const page = (await b.req(`/orders/${id}`)).html;
  assert.match(page, /class="khqr-amount">22,600៛</); assert.match(page, /class="khqr-usd">= \$5\.50</);
});

test('Bakong showing the riel amount marks the order paid', async () => {
  const b = await buyer(); const id = await buyKhqr(b);
  paidMd5.set(order(id).khqr_md5, { hash: 'h1', toAccountId: ACCOUNT, currency: 'KHR', amount: 22600 });
  recheck(id);
  assert.equal(JSON.parse((await b.req(`/orders/${id}/payment-status`)).html).status, 'paid');
});

test('a riel QR paid with the wrong amount or in dollars is flagged, not accepted', async () => {
  for (const tx of [{ currency: 'KHR', amount: 22500 }, { currency: 'USD', amount: 5.5 }]) {
    db.exec("DELETE FROM notices; DELETE FROM order_items; DELETE FROM stock_items; DELETE FROM orders; DELETE FROM sessions; DELETE FROM users WHERE is_admin = 0");
    const b = await buyer(); const id = await buyKhqr(b);
    paidMd5.set(order(id).khqr_md5, { hash: 'h2', toAccountId: ACCOUNT, ...tx });
    recheck(id);
    assert.equal(JSON.parse((await b.req(`/orders/${id}/payment-status`)).html).status, 'pending');
    assert.match(order(id).khqr_problem, /22,600៛ was due/);
  }
});

test('switching to dollars gives a waiting order a fresh dollar QR', async () => {
  const b = await buyer(); const id = await buyKhqr(b);
  assert.equal(order(id).khqr_riel, 22600);
  db.prepare("UPDATE settings SET value = 'USD' WHERE key = 'khqr.currency'").run();
  await b.req(`/orders/${id}`);
  const o = order(id);
  assert.equal(o.khqr_riel, null); assert.equal(parse(o.khqr)['53'], '840'); assert.equal(parse(o.khqr)['54'], '5.50');
});

test('the Payments page saves the currency and shows the rate', async () => {
  const a = await boss();
  const page = (await a.req('/admin/payments')).html;
  assert.match(page, /Riel \(៛\), at 4,100៛ for \$1/); assert.match(page, /<option value="KHR" selected>/);
  await a.submit('/admin/payments', '/admin/payments/khqr', { enabled: '1', account: ACCOUNT, name: 'SELLING KH', city: 'Phnom Penh', currency: 'USD' });
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'khqr.currency'").get().value, 'USD');
  assert.match((await a.req('/admin/activity?group=payments')).html, /USD/);
});

// ---------------------------------------------------------------- refunds to the balance
async function paidOrder() {
  const b = await buyer(); const id = await buyKhqr(b);
  const a = await boss();
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status: 'paid' });
  assert.equal(order(id).status, 'paid');
  return { a, b, id };
}

test('a paid KHQR order shows the refund choice; a waiting one does not', async () => {
  const b = await buyer(); const id = await buyKhqr(b);
  const a = await boss();
  assert.doesNotMatch((await a.req(`/orders/${id}`)).html, /name="refund"/);
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status: 'paid' });
  assert.match((await a.req(`/orders/${id}`)).html, /name="refund" value="1"[^]*give \$5\.50 back to the customer&#39;s balance/);
});

test('cancelling a paid order with the box ticked gives the money back to the balance', async () => {
  const { a, b, id } = await paidOrder();
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status: 'cancelled', refund: '1' });
  const o = order(id);
  assert.equal(o.status, 'cancelled'); assert.equal(o.refund_cents, 550); assert.equal(balance(), 550);
  const log = db.prepare("SELECT * FROM wallet_log WHERE kind = 'refund'").get();
  assert.equal(log.ref, `order:${id}`);
  assert.equal(db.prepare("SELECT kind FROM notices WHERE kind LIKE 'order.%' ORDER BY id DESC").get().kind, 'order.refunded');
  assert.match((await b.req(`/orders/${id}`)).html, /\$5\.50 was given back to the balance/);
  assert.match((await a.req('/admin/activity?group=orders')).html, /Gave \$5\.50 back to the balance for cancelled order/);
});

test('cancelling a paid order without the box gives nothing back', async () => {
  const { a, id } = await paidOrder();
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status: 'cancelled' });
  assert.equal(order(id).status, 'cancelled'); assert.equal(order(id).refund_cents, null); assert.equal(balance(), 0);
  assert.equal(db.prepare("SELECT kind FROM notices WHERE kind LIKE 'order.%' ORDER BY id DESC").get().kind, 'order.cancelled');
});

test('the refund box is ignored for an order that was never paid', async () => {
  const b = await buyer(); const id = await buyKhqr(b);
  const a = await boss();
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status: 'cancelled', refund: '1' });
  assert.equal(order(id).status, 'cancelled'); assert.equal(balance(), 0);
});

// ---------------------------------------------------------------- getting ready for the Bakong token
const { tokenExpiry } = require('../src/khqr');
const { createKhqrPay } = require('../src/khqrPay');
const jwt = (payload) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

test('the token end date is read from the token; anything else gives none', () => {
  assert.equal(tokenExpiry(jwt({ data: { id: 'x' }, iat: 1, exp: 1_800_000_000 })), 1_800_000_000_000);
  for (const bad of ['', 'tok', 'a.b.c', jwt({ iat: 1 })]) assert.equal(tokenExpiry(bad), null);
});

test('in the last week of the token, Telegram is told once a day', () => {
  const mem = openDb(':memory:'); const sent = [];
  const now = Date.UTC(2027, 0, 10, 3);
  const pay = createKhqrPay({ db: mem, settings: { khqr: () => ({}) }, bakongCfg: { token: jwt({ exp: (now + 3 * 86400000) / 1000 }) },
    notifier: { queue: (kind, id, d) => sent.push([kind, d]), scan: () => {} }, notices: {}, activity: {}, tx: (f) => f(), wallet: {} });
  assert.equal(pay.expiryTick(now - 30 * 86400000), false);           // a month before: nothing
  assert.equal(pay.expiryTick(now), true);
  assert.equal(pay.expiryTick(now + 3600000), false);                 // same day: not again
  assert.equal(pay.expiryTick(now + 86400000), true);                 // next day: again
  assert.deepEqual(sent.map(([k, d]) => [k, d.days]), [['bakongexpiry', 3], ['bakongexpiry', 2]]);
});

test('the test payment: make a QR for 100៛, Bakong confirms it, and it is logged', async () => {
  const a = await boss();
  let page = (await a.req('/admin/payments')).html;
  assert.match(page, /id="khqr-test"/); assert.match(page, /Make a test QR/); assert.doesNotMatch(page, />Check payment<\/button>/);
  await a.submit('/admin/payments', '/admin/payments/khqr/test', {});
  const test = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'khqr.test'").get().value);
  assert.equal(parse(test.text)['53'], '116'); assert.equal(parse(test.text)['54'], '100');
  page = (await a.req('/admin/payments')).html;
  assert.match(page, /class="khqr-amount">100៛</); assert.doesNotMatch(page, /khqr-usd/); assert.match(page, />Check payment<\/button>/);
  let r = await a.submit('/admin/payments', '/admin/payments/khqr/test/check', {});
  assert.match((await a.req(r.location)).html, /does not show this payment yet/);
  paidMd5.set(test.md5, { hash: 'h9', toAccountId: ACCOUNT, currency: 'KHR', amount: 100 });
  r = await a.submit('/admin/payments', '/admin/payments/khqr/test/check', {});
  page = (await a.req(r.location)).html;
  assert.match(page, /It works: Bakong confirmed the test payment \(100 KHR\)/); assert.match(page, /Bakong confirmed the test payment on/);
  assert.match((await a.req('/admin/activity?group=payments')).html, /Bakong confirmed a test KHQR payment/);
});

test('a test payment to another account is reported, not accepted', async () => {
  const a = await boss();
  await a.submit('/admin/payments', '/admin/payments/khqr/test', {});
  const test = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'khqr.test'").get().value);
  paidMd5.set(test.md5, { toAccountId: 'other@wing', currency: 'KHR', amount: 100 });
  const r = await a.submit('/admin/payments', '/admin/payments/khqr/test/check', {});
  assert.match((await a.req(r.location)).html, /paid to other@wing, not to your account/);
});

// ---------------------------------------------------------------- banks that share one Bakong ID (ACLEDA: khqr@aclb)
test('with an account number and bank, the QR names the account the way the bank QR does', () => {
  const f = parse(buildKhqr({ accountId: 'khqr@aclb', accountInfo: '012345678', bank: 'ACLEDA', name: 'SELLING KH', cents: 100, bill: '1' }));
  assert.equal(f['29'], '0009khqr@aclb01090123456780206ACLEDA');
  assert.equal(parse(buildKhqr({ accountId: ACCOUNT, name: 'X Y', cents: 100, bill: '1' }))['29'], `00${String(ACCOUNT.length).padStart(2, '0')}${ACCOUNT}`);
});

test('the Payments page saves the account number and bank, and orders get them in their QR', async () => {
  const a = await boss();
  let r = await a.submit('/admin/payments', '/admin/payments/khqr', { enabled: '1', account: 'khqr@aclb', account_info: '012 345', bank: 'ACLEDA', name: 'SELLING KH', city: 'Phnom Penh', currency: 'KHR' });
  assert.equal(r.status, 400); assert.match(r.html, /account number can only have digits/);
  await a.submit('/admin/payments', '/admin/payments/khqr', { enabled: '1', account: 'khqr@aclb', account_info: '012345678', bank: 'ACLEDA', name: 'SELLING KH', city: 'Phnom Penh', currency: 'KHR' });
  assert.match((await a.req('/admin/payments')).html, /name="account_info"[^>]*value="012345678"/);
  const b = await buyer(); const id = await buyKhqr(b);
  assert.deepEqual(parse(parse(order(id).khqr)['29']), { '00': 'khqr@aclb', '01': '012345678', '02': 'ACLEDA' });
  assert.match((await a.req('/admin/activity?group=payments')).html, /ACLEDA …678/);
});

test('changing the KHQR settings throws away the old test QR', async () => {
  const a = await boss();
  await a.submit('/admin/payments', '/admin/payments/khqr/test', {});
  assert.ok(db.prepare("SELECT 1 FROM settings WHERE key = 'khqr.test'").get());
  await a.submit('/admin/payments', '/admin/payments/khqr', { enabled: '1', account: ACCOUNT, name: 'SOK DARA', city: 'Phnom Penh', currency: 'KHR' });
  assert.equal(db.prepare("SELECT 1 FROM settings WHERE key = 'khqr.test'").get(), undefined);
});

// ---------------------------------------------------------------- the shop's own bank QR picture (ACLEDA, ABA, Wing)
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
async function savePayments(a, extra = {}, files = {}) {
  const page = (await a.req('/admin/payments')).html;
  const fd = new FormData();
  const fields = { _csrf: page.match(/name="_csrf" value="([^"]+)"/)[1], cod_enabled: '1', acleda_enabled: '1', acleda_account: 'ACLEDA · SOK DARA · 012 345 678', ...extra };
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const [k, buf] of Object.entries(files)) fd.append(k, new Blob([buf]), 'qr.png');
  return a.req('/admin/payments', { method: 'POST', body: fd });
}

test('the admin uploads their ACLEDA QR; customers see it on the order and top-up pages; it can be removed', async () => {
  const a = await boss();
  let r = await savePayments(a, {}, { acleda_qr: PNG });
  assert.equal(r.status, 302);
  const row = db.prepare("SELECT mime, length(data) AS n FROM pay_qr WHERE method = 'acleda'").get();
  assert.deepEqual({ ...row }, { mime: 'image/png', n: PNG.length });
  const page = (await a.req('/admin/payments')).html;
  assert.match(page, /class="pay-qr-thumb" src="\/pay-qr\/acleda\?v=\d+"/); assert.match(page, /name="acleda_qr_remove"/);
  const img = await fetch(`${base}/pay-qr/acleda`);
  assert.equal(img.headers.get('content-type'), 'image/png'); assert.equal(Buffer.from(await img.arrayBuffer()).length, PNG.length);
  assert.equal((await fetch(`${base}/pay-qr/khqr`)).status, 404);

  const b = await buyer();
  await b.submit('/shop', '/cart/add', { product_id: String(codes()), qty: '1' });
  const o = await b.submit('/checkout', null, { name: 'Dara', phone: '096555111', contact: '@dara', payment: 'acleda' });
  const orderPage = (await b.req(o.location)).html;
  assert.match(orderPage, /<figure class="bank-qr"><img src="\/pay-qr\/acleda\?v=\d+"/); assert.match(orderPage, /type the amount <strong>\$5\.50<\/strong>/);
  assert.match((await b.req('/wallet')).html, /class="acct-qr" src="\/pay-qr\/acleda/);

  r = await savePayments(a, { acleda_qr_remove: '1' });
  assert.equal(db.prepare("SELECT 1 FROM pay_qr WHERE method = 'acleda'").get(), undefined);
  assert.match((await a.req('/admin/activity?group=payments')).html, /ACLEDA \/ KHQR QR picture/);
});

test('a file that is not a picture is refused and nothing is saved', async () => {
  db.exec('DELETE FROM pay_qr');
  const a = await boss();
  const r = await savePayments(a, { acleda_account: 'changed' }, { acleda_qr: Buffer.from('not an image at all, just text') });
  assert.equal(r.status, 400); assert.match(r.html, /Please choose a picture/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pay_qr').get().n, 0);
});

test('customers cannot upload a shop QR', async () => {
  const b = await buyer();
  const page = (await b.req('/account')).html;
  const fd = new FormData(); fd.append('_csrf', page.match(/name="_csrf" value="([^"]+)"/)?.[1] || ''); fd.append('acleda_qr', new Blob([PNG]), 'qr.png');
  const r = await b.req('/admin/payments', { method: 'POST', body: fd });
  assert.notEqual(r.status, 302);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pay_qr').get().n, 0);
});

// ---------------------------------------------------------------- the Telegram message for a top-up request
test('the top-up message tells who asked, how to reach them, the reference, bonus and balance', async () => {
  const b = await buyer();
  const u = db.prepare("SELECT id FROM users WHERE email = 'buyer@gmail.com'").get();
  db.prepare("UPDATE users SET phone = '012345678', contact = '@dara', balance_cents = 250 WHERE id = ?").run(u.id);
  const id = Number(db.prepare("INSERT INTO topup_requests (user_id, amount_cents, method, reference, bonus_bp, created_at) VALUES (?, 1000, 'acleda', 'TU-7KQ2', 500, ?)")
    .run(u.id, Date.now()).lastInsertRowid);
  tgSent.length = 0;
  notifier.queue('topup', id); notifier.scan(); await notifier.idle();
  const text = tgSent.find((x) => /Top-up request #/.test(x));
  assert.match(text, new RegExp(`^💰 <b>Top-up request #${id}</b>: \\$10\\.00\\n👤 Dara · buyer@gmail\\.com\\n📞 012345678 · @dara\\n💳 ACLEDA / KHQR · Ref <code>TU-7KQ2</code>\\n🎁 Bonus \\+\\$0\\.50 \\(5%\\) when approved\\n💼 Balance \\$2\\.50 → \\$13\\.00 after approval\\n🆕 First top-up from this customer\\n⏳ No screenshot yet\\n⏰ `));
  assert.match(text, /Check the money arrived, then tap Approve\.$/); // no links: the test shop has no https address
  assert.ok(b);
});

// ---------------------------------------------------------------- not enough balance at checkout → KHQR top-up → back to checkout
test('a KHQR top-up started from checkout is credited by Bakong and leads straight back to checkout, balance chosen', async () => {
  db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('promo.topup_bonus', '0', 1)").run(); // exact numbers: no bonus
  const b = await buyer();
  await b.submit('/shop', '/cart/add', { product_id: String(codes()), qty: '1' });
  const checkout = (await b.req('/checkout')).html;
  const link = checkout.match(/href="(\/wallet\?amount=6\.00&(?:amp;)?for=cart)"/)?.[1].replace(/&amp;/g, '&');
  assert.ok(link, 'checkout offers a top-up for the missing amount, rounded up to whole dollars');
  const wallet = (await b.req(link)).html;
  assert.match(wallet, /<input type="hidden" name="for" value="cart">/);
  const csrf = wallet.match(/name="_csrf" value="([^"]+)"/)[1];
  const fd = new FormData(); for (const [k, v] of Object.entries({ _csrf: csrf, for: 'cart', amount: '6.00', method: 'khqr' })) fd.append(k, v);
  await b.req('/wallet/topup', { method: 'POST', body: fd });
  const r = db.prepare('SELECT * FROM topup_requests ORDER BY id DESC').get();
  assert.equal(r.for_cart, 1); assert.equal(r.khqr_riel, 24600); // a riel QR, at today's rate

  // not paid yet: the page keeps waiting
  let s = JSON.parse((await b.req(`/wallet/requests/${r.id}/payment-status`)).html);
  assert.equal(s.status, 'pending'); assert.equal(s.next, undefined);
  // Bakong shows the payment: credited, and the page is sent back to checkout
  paidMd5.set(r.khqr_md5, { hash: 'th1', toAccountId: ACCOUNT, currency: 'KHR', amount: 24600 });
  db.prepare('UPDATE topup_requests SET khqr_checked_at = 0 WHERE id = ?').run(r.id);
  s = JSON.parse((await b.req(`/wallet/requests/${r.id}/payment-status`)).html);
  assert.equal(s.status, 'approved'); assert.equal(s.next, '/checkout');
  assert.equal(balance(), 600);
  const back = (await b.req('/checkout')).html;
  assert.match(back, /Your top-up is in\. Check your order and press Confirm/);
  assert.match(back, /name="payment" value="wallet" checked/);
  // the balance page also offers the way back, for a customer who arrives there later
  assert.match((await b.req('/wallet')).html, /class="callout ok-text cart-ready"[^]*href="\/checkout"/);

  // Review, then Confirm: the order is paid from the balance and the code is delivered
  const fields = { name: 'Dara', phone: '096555111', contact: '@dara', payment: 'wallet' };
  const review = await b.submit('/checkout', null, fields);
  const expect = review.html.match(/name="expect" value="(\d+)"/)[1];
  const done = await b.req('/checkout', { method: 'POST', form: { _csrf: review.html.match(/name="_csrf" value="([^"]+)"/)[1], ...fields, step: 'confirm', expect } });
  const id = Number(done.location.split('/')[2]);
  assert.equal(order(id).status, 'paid'); assert.equal(balance(), 50);
  assert.match((await b.req(`/orders/${id}`)).html, /CODE-1/);
  // cart empty now: no more "finish your order"
  assert.doesNotMatch((await b.req('/wallet')).html, /cart-ready/);
});

test('a normal top-up (not from checkout) just reloads the balance page, bonus included', async () => {
  db.prepare("DELETE FROM settings WHERE key LIKE 'promo.%'").run(); // the default 5% top-up bonus
  const b = await buyer();
  const wallet = (await b.req('/wallet')).html;
  assert.doesNotMatch(wallet, /name="for" value="cart"/);
  const fd = new FormData(); for (const [k, v] of Object.entries({ _csrf: wallet.match(/name="_csrf" value="([^"]+)"/)[1], amount: '5.00', method: 'khqr' })) fd.append(k, v);
  await b.req('/wallet/topup', { method: 'POST', body: fd });
  const r = db.prepare('SELECT * FROM topup_requests ORDER BY id DESC').get();
  assert.equal(r.for_cart, 0);
  paidMd5.set(r.khqr_md5, { hash: 'th2', toAccountId: ACCOUNT, currency: 'KHR', amount: r.khqr_riel });
  db.prepare('UPDATE topup_requests SET khqr_checked_at = 0 WHERE id = ?').run(r.id);
  const s = JSON.parse((await b.req(`/wallet/requests/${r.id}/payment-status`)).html);
  assert.equal(s.status, 'approved'); assert.equal(s.next, undefined); assert.equal(balance(), 525);
});

// ---------------------------------------------------------------- every top-up is told on Telegram straight away, KHQR included
test('a KHQR top-up sends a Telegram alert as soon as it is asked for, with Approve / Reject buttons', async () => {
  const b = await buyer();
  const wallet = (await b.req('/wallet')).html;
  const fd = new FormData(); for (const [k, v] of Object.entries({ _csrf: wallet.match(/name="_csrf" value="([^"]+)"/)[1], amount: '2.00', method: 'khqr' })) fd.append(k, v);
  tgSent.length = 0;
  await b.req('/wallet/topup', { method: 'POST', body: fd });
  await notifier.idle();
  const r = db.prepare('SELECT * FROM topup_requests ORDER BY id DESC').get();
  const text = tgSent.find((x) => new RegExp(`Top-up request #${r.id}`).test(x));
  assert.ok(text, 'no Telegram alert for the KHQR top-up');
  assert.match(text, /Bakong KHQR \(scan with any bank app\) · 8,200៛ · waiting for the customer to scan/);
  assert.match(text, /added by itself once Bakong confirms the payment/);
  assert.doesNotMatch(text, /screenshot/i);
});

// ---------------------------------------------------------------- sale and "top-up successful" alerts
test('buying straight from the balance sends a SALE alert: who, what, paid from the balance, balance left, delivered by itself', async () => {
  const b = await buyer();
  const u = db.prepare("SELECT id FROM users WHERE email = 'buyer@gmail.com'").get();
  db.prepare('UPDATE users SET balance_cents = 1000 WHERE id = ?').run(u.id);
  await b.submit('/shop', '/cart/add', { product_id: String(codes()), qty: '1' });
  const review = await b.submit('/checkout', null, { name: 'Dara', phone: '096555111', contact: '@dara', payment: 'wallet' });
  const expect = review.html.match(/name="expect" value="(\d+)"/)[1];
  tgSent.length = 0;
  await b.submit('/checkout', null, { name: 'Dara', phone: '096555111', contact: '@dara', payment: 'wallet', step: 'confirm', expect });
  await notifier.idle();
  const m = tgSent.find((x) => /SALE<\/b>/.test(x));
  assert.ok(m, 'no SALE alert');
  assert.match(m, /✅ <b>SALE<\/b> · order #\d+: \$5\.50/);
  assert.match(m, /👤 Dara · buyer@gmail\.com/);
  assert.match(m, /• Code pack × 1 · \$5\.50/);
  assert.match(m, /Account balance · paid straight away/);
  assert.match(m, /💼 Balance left \$4\.50/);
  assert.match(m, /Codes \/ links were sent to the customer automatically/);
  assert.doesNotMatch(m, /CODE-1/); // the code itself never goes to Telegram
});

test('approving a top-up on the website sends "Top-up successful" with the new balance', async () => {
  db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('promo.topup_bonus', '0', 1)").run();
  await buyer();
  const u = db.prepare("SELECT id FROM users WHERE email = 'buyer@gmail.com'").get();
  const id = Number(db.prepare("INSERT INTO topup_requests (user_id, amount_cents, method, reference, bonus_bp, created_at) VALUES (?, 300, 'acleda', 'TU-9', 0, ?)").run(u.id, Date.now()).lastInsertRowid);
  const a = await boss();
  tgSent.length = 0;
  await a.submit('/admin/payments', `/admin/topups/${id}/approve`, {});
  await notifier.idle();
  const m = tgSent.find((x) => /successful/.test(x));
  assert.ok(m, 'no success alert');
  assert.match(m, new RegExp(`✅ <b>Top-up #${id} successful</b>: \\$3\\.00`));
  assert.match(m, /ACLEDA \/ KHQR · Approved on the website by Boss/);
  assert.match(m, /Balance now \$3\.00/);
});

// ---------------------------------------------------------------- customer site polish
test('"Buy now" on the product page goes straight to checkout with the product in the cart', async () => {
  const b = await buyer(); const pid = codes();
  const page = (await b.req(`/shop/${pid}`)).html;
  assert.match(page, /name="buy" value="now"/); assert.match(page, /data-qty-step/);
  const r = await b.req('/cart/add', { method: 'POST', form: { _csrf: page.match(/name="_csrf" value="([^"]+)"/)[1], product_id: String(pid), qty: '2', buy: 'now' } });
  assert.equal(r.location, '/checkout');
  assert.match((await b.req('/checkout')).html, /Code pack × 2/);
});

test('a waiting KHQR order shows the QR card first and no screenshot form (Bakong confirms it)', async () => {
  const b = await buyer(); const id = await buyKhqr(b);
  const html = (await b.req(`/orders/${id}`)).html;
  assert.match(html, /class="pay-now in-card" data-pay-poll="\/orders\/\d+\/payment-status"/);
  assert.ok(html.indexOf('pay-now in-card') < html.indexOf('deliver-box'), 'the payment comes before the delivery box');
  assert.doesNotMatch(html, /Upload screenshot/);
  assert.match(html, /Waiting for your payment/);
});

test('the shop can be sorted: newest, price both ways, most popular; anything else falls back to newest', async () => {
  const b = await buyer();
  const add = (name, cents) => Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES (?, ?, 5, 1, 'link', 'count', 1)").run(name, cents).lastInsertRowid);
  const cheap = add('Sort Cheap', 100); const mid = add('Sort Mid', 500); const dear = add('Sort Dear', 900);
  const u = db.prepare("SELECT id FROM users WHERE email = 'buyer@gmail.com'").get();
  const o = Number(db.prepare("INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate, ship_name, ship_phone, ship_province, ship_address, created_at) VALUES (?, 'paid', 'wallet', 500, 0, 500, 4100, 'D', '0', '', '', ?)").run(u.id, Date.now()).lastInsertRowid);
  db.prepare("INSERT INTO order_items (order_id, product_id, name, unit_price_cents, qty) VALUES (?, ?, 'Sort Mid', 500, 3)").run(o, mid);
  const order = async (sort) => { const html = (await b.req(`/shop?q=Sort&sort=${sort}`)).html; return ['Sort Cheap', 'Sort Mid', 'Sort Dear'].sort((x, y) => html.indexOf(x) - html.indexOf(y)); };
  assert.deepEqual(await order('price_asc'), ['Sort Cheap', 'Sort Mid', 'Sort Dear']);
  assert.deepEqual(await order('price_desc'), ['Sort Dear', 'Sort Mid', 'Sort Cheap']);
  assert.deepEqual(await order('new'), ['Sort Dear', 'Sort Mid', 'Sort Cheap']);
  assert.equal((await order('popular'))[0], 'Sort Mid');
  assert.deepEqual(await order('id;DROP'), ['Sort Dear', 'Sort Mid', 'Sort Cheap']);
  assert.match((await b.req('/shop?sort=price_asc')).html, /<option value="price_asc" selected>/);
  assert.ok(cheap && dear);
});

test('My orders shows 20 at a time with Newer / Older links', async () => {
  const b = await buyer();
  const u = db.prepare("SELECT id FROM users WHERE email = 'buyer@gmail.com'").get();
  for (let i = 0; i < 25; i++) db.prepare("INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate, ship_name, ship_phone, ship_province, ship_address, created_at) VALUES (?, 'paid', 'wallet', 100, 0, 100, 4100, 'D', '0', '', '', ?)").run(u.id, Date.now() + i);
  const p1 = (await b.req('/orders')).html;
  assert.equal((p1.match(/class="order-card"/g) || []).length, 20);
  assert.match(p1, /Page 1 of 2/); assert.match(p1, /href="\/orders\?page=2">Older →/);
  const p2 = (await b.req('/orders?page=2')).html;
  assert.equal((p2.match(/class="order-card"/g) || []).length, 5);
  assert.match(p2, /href="\/orders\?page=1">← Newer/);
  assert.match((await b.req('/orders?page=99')).html, /Page 2 of 2/); // past the end: the last page
});
