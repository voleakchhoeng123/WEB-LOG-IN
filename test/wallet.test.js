// Customer profile, account balance (top-up requests, spending, refunds) and the admin side of it.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db;
const pw = 'correct-horse-9';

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
const customer = async (name = `Buyer ${++n}`, email = `w${n}@gmail.com`, extra = {}) => {
  const b = browser();
  await b.submit('/register', null, { name, email, password: pw, confirm: pw, ...extra });
  b.email = email;
  return b;
};
const admin = async (lang) => { const b = browser(lang); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const uid = (email) => db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
const bal = (email) => db.prepare('SELECT balance_cents FROM users WHERE email = ?').get(email).balance_cents;
const setBal = (email, cents) => db.prepare('UPDATE users SET balance_cents = ? WHERE email = ?').run(cents, email);

const fresh = () => db.exec(`DELETE FROM wallet_log; DELETE FROM topup_requests; DELETE FROM activity_log; DELETE FROM settings; DELETE FROM stock_items;
  DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM sessions; DELETE FROM users WHERE is_admin = 0;`);
// The older tests are about plain top-ups, so the lifetime bonus starts switched off; the bonus tests turn it on.
const plain = () => { fresh(); db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('promo.topup_bonus', '0', 1)").run(); };

function listProduct(name, values, price = 500) {
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES (?, ?, 0, 1, 'link', 'items', ?)")
    .run(name, price, Date.now()).lastInsertRowid);
  for (const v of values) db.prepare('INSERT INTO stock_items (product_id, value, created_at) VALUES (?, ?, ?)').run(id, v, Date.now());
  db.prepare('UPDATE products SET stock = ? WHERE id = ?').run(values.length, id);
  return id;
}
const parcel = (price = 500) => Number(db.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Parcel', ?, 9, ?)").run(price, Date.now()).lastInsertRowid);

const topup = (b, fields = {}) => b.submit('/account', '/wallet/topup', { amount: '10.00', method: 'aba', reference: 'ABA-TXN-123', ...fields });
// Paying from the balance is two steps: Place order shows the review page, "Confirm and pay" pays. This follows both,
// the way a browser does, and returns the last response (or the first one if it was refused before the review).
const checkoutFields = (payment, physical) => ({ name: 'Sok', phone: '012345678', contact: '@sok', payment,
  ...(physical ? { province: 'Kampot', address: 'Street 9, Kampot' } : {}) });
const confirmPay = async (b, fields) => {
  const first = await b.submit('/checkout', null, fields);
  const expect = /name="expect" value="(\d+)"/.exec(first.html || '')?.[1];
  if (first.status !== 200 || expect === undefined) return first;
  return b.req('/checkout', { method: 'POST', form: { _csrf: b.csrf(first.html), ...fields, step: 'confirm', expect } });
};
const pay = async (b, productId, { payment = 'wallet', qty = 1, physical = false } = {}) => {
  await b.submit('/shop', '/cart/add', { product_id: String(productId), qty: String(qty) });
  return payment === 'wallet' ? confirmPay(b, checkoutFields(payment, physical))
    : b.submit('/checkout', null, checkoutFields(payment, physical));
};
const orderId = (r) => Number(/\/orders\/(\d+)/.exec(r.location || '')?.[1]);

// ---------------------------------------------------------------- registration and profile
test('registration can include a phone and a Telegram name (both optional) and saves them', async () => {
  plain();
  const b = await customer('Dara', 'dara@gmail.com', { phone: '+855 12 345 678', contact: '@dara_kh' });
  const row = db.prepare("SELECT phone, contact, balance_cents FROM users WHERE email = 'dara@gmail.com'").get();
  assert.deepEqual({ ...row }, { phone: '012345678', contact: '@dara_kh', balance_cents: 0 });
  await customer('Plain', 'plain@gmail.com'); // nothing extra is fine
  assert.equal(db.prepare("SELECT phone FROM users WHERE email = 'plain@gmail.com'").get().phone, null);
  const bad = await browser().submit('/register', null, { name: 'X', email: 'x@gmail.com', password: pw, confirm: pw, phone: '12' });
  assert.equal(bad.status, 400); assert.match(bad.html, /valid Cambodian phone number/);
  assert.match(bad.html, /name="phone"[^>]*value="12"/); // what was typed is kept
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'x@gmail.com'").get().n, 0);
});

test('the register page asks for phone and Telegram', async () => {
  const html = (await browser().req('/register')).html;
  assert.match(html, /name="phone"/); assert.match(html, /name="contact"/);
});

test('Account page: details, balance, orders and spending; customers only', async () => {
  plain();
  const b = await customer('Sokha <b>Lee</b>', 'sokha@gmail.com', { phone: '012345678' });
  const html = (await b.req('/account')).html;
  assert.match(html, /Sokha &lt;b&gt;Lee&lt;\/b&gt;/); assert.doesNotMatch(html, /Sokha <b>/);
  assert.match(html, /sokha@gmail\.com/); assert.match(html, /Member since/);
  assert.match(html, /<span class="stat-n">\$0\.00<\/span><span class="stat-l">Account balance<\/span>/);
  assert.match(html, /href="\/wallet">Top up/);
  assert.match(html, /name="phone"[^>]*value="012345678"/);
  assert.match(html, /id="email-ro"[^>]*readonly/);
  assert.equal((await browser().req('/account')).location, '/login');
  assert.equal((await (await admin()).req('/account')).location, '/admin');
  const menu = html.match(/<nav class="bottom"[\s\S]*?<\/nav>/)[0];
  assert.match(menu, /href="\/account" aria-current="page"/);
});

test('editing details: saved, validated, and the email cannot be changed', async () => {
  plain();
  const b = await customer('Old Name', 'edit@gmail.com');
  const r = await b.submit('/account', null, { name: 'New Name', phone: '096 123 4567', contact: '@newname', province: 'Kampot', address: 'Street 1, Kampot', email: 'hacker@x.com' });
  assert.equal(r.location, '/account');
  const u = db.prepare("SELECT * FROM users WHERE id = (SELECT MAX(id) FROM users WHERE is_admin = 0)").get();
  assert.deepEqual([u.email, u.name, u.phone, u.contact, u.province, u.address], ['edit@gmail.com', 'New Name', '0961234567', '@newname', 'Kampot', 'Street 1, Kampot']);
  for (const [form, msg] of [[{ name: '' }, /full name/], [{ name: 'A', phone: 'abc' }, /valid Cambodian phone/], [{ name: 'A', province: 'Mars' }, /province or city/],
    [{ name: 'A', contact: 'x'.repeat(101) }, /too long/], [{ name: 'A', address: 'x'.repeat(301) }, /too long/]]) {
    const bad = await b.submit('/account', null, form);
    assert.equal(bad.status, 400, JSON.stringify(form)); assert.match(bad.html, msg);
  }
  assert.equal(db.prepare('SELECT name FROM users WHERE id = ?').get(u.id).name, 'New Name');
  // clearing optional fields works
  await b.submit('/account', null, { name: 'New Name', phone: '', contact: '', province: '', address: '' });
  assert.equal(db.prepare('SELECT phone, province FROM users WHERE id = ?').get(u.id).phone, null);
});

test('checkout is filled in from the saved details', async () => {
  plain();
  const b = await customer('Chenda', 'chenda@gmail.com', { phone: '012345678', contact: '@chenda' });
  await b.submit('/account', null, { name: 'Chenda', phone: '012345678', contact: '@chenda', province: 'Kampot', address: 'Street 7, Kampot' });
  const p = parcel(); const d = listProduct('Digi', ['k-1']);
  await b.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  let html = (await b.req('/checkout')).html;
  assert.match(html, /name="phone"[^>]*value="012345678"/); assert.match(html, /<option value="Kampot" selected>/); assert.match(html, /Street 7, Kampot/);
  await b.submit('/cart', '/cart/update', { product_id: String(p), qty: '0' });
  await b.submit('/shop', '/cart/add', { product_id: String(d), qty: '1' });
  html = (await b.req('/checkout')).html;
  assert.match(html, /name="contact"[^>]*value="@chenda"/);
});

test('changing the password: needs the current one, logs out other devices, keeps this one', async () => {
  plain();
  const phone = await customer('Pwd', 'pwd@gmail.com');
  const laptop = browser();
  await laptop.submit('/login', null, { email: 'pwd@gmail.com', password: pw });
  assert.match((await laptop.req('/account')).html, /Pwd/);
  const wrong = await phone.submit('/account', '/account/password', { current: 'nope-nope-12', password: 'brand-new-pass-1', confirm: 'brand-new-pass-1' });
  assert.equal(wrong.status, 400); assert.match(wrong.html, /current password is not correct/);
  for (const [form, msg] of [[{ password: 'short', confirm: 'short' }, /at least 8/], [{ password: 'brand-new-pass-1', confirm: 'different-pass-1' }, /do not match/]]) {
    const bad = await phone.submit('/account', '/account/password', { current: pw, ...form });
    assert.equal(bad.status, 400); assert.match(bad.html, msg);
  }
  const ok = await phone.submit('/account', '/account/password', { current: pw, password: 'brand-new-pass-1', confirm: 'brand-new-pass-1' });
  assert.equal(ok.location, '/account');
  assert.match((await phone.req('/account')).html, /Your password was changed/);
  assert.equal((await laptop.req('/account')).location, '/login', 'the other device is logged out');
  assert.equal((await browser().submit('/login', null, { email: 'pwd@gmail.com', password: pw })).status, 401);
  assert.equal((await browser().submit('/login', null, { email: 'pwd@gmail.com', password: 'brand-new-pass-1' })).location, '/');
});

test('a Google-only account sees no password form', async () => {
  plain();
  const b = await customer('Goo', 'goo@gmail.com');
  db.prepare("UPDATE users SET password_hash = NULL, google_id = 'g-1' WHERE email = 'goo@gmail.com'").run();
  const html = (await b.req('/account')).html;
  assert.doesNotMatch(html, /action="\/account\/password"/); assert.match(html, /sign in with Google/);
});

// ---------------------------------------------------------------- top-up requests
test('the balance page shows the balance, how to top up and where to send the money', async () => {
  plain();
  const b = await customer();
  const html = (await b.req('/wallet')).html;
  assert.match(html, /<span class="stat-n">\$0\.00<\/span><span class="stat-l">Available to spend<\/span>/);
  assert.match(html, /ABA Pay \/ KHQR/); assert.match(html, /ABA 000 111 222 - Demo/);
  assert.match(html, /name="amount"/); assert.doesNotMatch(html, /value="cod"/); // cash is not a way to top up
  assert.equal((await browser().req('/wallet')).location, '/login');
  assert.equal((await (await admin()).req('/wallet')).location, '/admin');
});

test('a top-up is a request: the balance only changes once an admin approves it', async () => {
  plain();
  const b = await customer('Topper', 'topper@gmail.com');
  const r = await topup(b, { amount: '12.50', reference: 'TXN-9' });
  assert.equal(r.location, '/wallet');
  assert.equal(bal('topper@gmail.com'), 0);
  const row = db.prepare('SELECT * FROM topup_requests').get();
  assert.deepEqual([row.amount_cents, row.method, row.reference, row.status], [1250, 'aba', 'TXN-9', 'pending']);
  let html = (await b.req('/wallet')).html;
  assert.match(html, /Waiting for the shop/); assert.match(html, /\$12\.50/); assert.match(html, /<span class="stat-n">1<\/span><span class="stat-l">Top-ups waiting/);
  const a = await admin();
  const dash = (await a.req('/admin')).html;
  assert.match(dash, /<h2>Top-ups to approve<\/h2><span class="count-pill hot">1<\/span>/);
  const pay_ = (await a.req('/admin/payments')).html;
  assert.match(pay_, /id="topups"/); assert.match(pay_, /Topper/); assert.match(pay_, /TXN-9/); assert.match(pay_, /\/admin\/topups\/\d+\/approve/);
  const ok = await a.submit('/admin/payments', `/admin/topups/${row.id}/approve`, {});
  assert.equal(ok.location, '/admin/payments#topups');
  assert.equal(bal('topper@gmail.com'), 1250);
  const led = db.prepare('SELECT * FROM wallet_log').get();
  assert.deepEqual([led.kind, led.amount_cents, led.balance_after, led.admin_id], ['topup', 1250, 1250, uid('boss@shop.com')]);
  html = (await b.req('/wallet')).html;
  assert.match(html, /<span class="stat-n">\$12\.50<\/span>/); assert.match(html, /Approved/); assert.match(html, /Top-up/);
  assert.match((await a.req('/admin/activity')).html, /Approved a top-up of \$12\.50 for topper@gmail\.com/);
});

test('approving twice never pays twice, even at the same moment', async () => {
  plain();
  const b = await customer('Once', 'once@gmail.com');
  await topup(b, { amount: '20.00' });
  const id = db.prepare('SELECT id FROM topup_requests').get().id;
  const a1 = await admin(); const a2 = await admin();
  const t1 = a1.csrf((await a1.req('/admin/payments')).html); const t2 = a2.csrf((await a2.req('/admin/payments')).html);
  const [r1, r2] = await Promise.all([
    a1.req(`/admin/topups/${id}/approve`, { method: 'POST', form: { _csrf: t1 } }),
    a2.req(`/admin/topups/${id}/approve`, { method: 'POST', form: { _csrf: t2 } }),
  ]);
  assert.equal(bal('once@gmail.com'), 2000);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wallet_log WHERE kind = 'topup'").get().n, 1);
  const flashes = (await a1.req('/admin/payments')).html + (await a2.req('/admin/payments')).html;
  assert.match(flashes, /already decided|Approved\./);
  void r1; void r2;
});

test('rejecting adds nothing and shows the reason to the customer', async () => {
  plain();
  const b = await customer('Rej', 'rej@gmail.com');
  await topup(b);
  const id = db.prepare('SELECT id FROM topup_requests').get().id;
  const a = await admin();
  await a.submit('/admin/payments', `/admin/topups/${id}/reject`, { note: 'We did not receive it' });
  assert.equal(bal('rej@gmail.com'), 0);
  assert.equal(db.prepare('SELECT status FROM topup_requests').get().status, 'rejected');
  assert.match((await b.req('/wallet')).html, /We did not receive it/);
  // a decided request cannot be approved afterwards
  await a.submit('/admin/payments', `/admin/topups/${id}/approve`, {});
  assert.equal(bal('rej@gmail.com'), 0);
});

test('top-up requests are checked: amount, method, reference, and no more than three waiting', async () => {
  plain();
  const b = await customer('Chk', 'chk@gmail.com');
  const cases = [[{ amount: '0.50' }, /from \$1\.00 to \$1000\.00/], [{ amount: '5000' }, /from \$1\.00 to \$1000\.00/], [{ amount: 'abc' }, /from \$1\.00/], [{ amount: '' }, /from \$1\.00/],
    [{ method: 'cod' }, /how you sent the money/], [{ method: 'wing' }, /how you sent the money/], [{ reference: 'ab' }, /transaction ID/], [{ reference: 'x'.repeat(101) }, /transaction ID/]];
  for (const [form, msg] of cases) {
    const r = await topup(b, form);
    assert.equal(r.status, 400, JSON.stringify(form)); assert.match(r.html, msg);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM topup_requests').get().n, 0);
  for (let i = 0; i < 3; i++) assert.equal((await topup(b)).status, 302);
  const fourth = await topup(b);
  assert.equal(fourth.status, 400); assert.match(fourth.html, /already have 3 top-up requests waiting/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM topup_requests').get().n, 3);
  // somebody else is not affected
  assert.equal((await topup(await customer())).status, 302);
});

test('a customer can withdraw a waiting request, but not someone else\'s or a decided one', async () => {
  plain();
  const a = await customer('A', 'a1@gmail.com'); const c = await customer('C', 'c1@gmail.com');
  await topup(a); await topup(a);
  const [first, second] = db.prepare('SELECT id FROM topup_requests ORDER BY id').all().map((r) => r.id);
  assert.match((await c.submit('/wallet', `/wallet/requests/${first}/cancel`, {})).location, /wallet/);
  assert.equal(db.prepare('SELECT status FROM topup_requests WHERE id = ?').get(first).status, 'pending'); // not theirs
  await a.submit('/wallet', `/wallet/requests/${first}/cancel`, {});
  assert.equal(db.prepare('SELECT status FROM topup_requests WHERE id = ?').get(first).status, 'cancelled');
  await (await admin()).submit('/admin/payments', `/admin/topups/${second}/approve`, {});
  await a.submit('/wallet', `/wallet/requests/${second}/cancel`, {});
  assert.equal(db.prepare('SELECT status FROM topup_requests WHERE id = ?').get(second).status, 'approved');
  // a cancelled request cannot be approved
  await (await admin()).submit('/admin/payments', `/admin/topups/${first}/approve`, {});
  assert.equal(bal('a1@gmail.com'), 1000);
});

test('with no payment account set up, top-up still works: the shop messages the details; the form asks how to reach the customer', async () => {
  plain();
  const a = await admin();
  await a.submit('/admin/payments', null, { cod_enabled: '1', aba_enabled: '', aba_account: 'ABA 1' }); // no online method on
  const b = await customer('Man', 'man@gmail.com', { contact: '@man_kh' });
  const html = (await b.req('/wallet')).html;
  assert.doesNotMatch(html, /Top-up is not available/);
  assert.match(html, /class="tracker"/); assert.match(html, /data-amount="10\.00"/); // the flow is all there
  assert.match(html, /name="method" value="manual"/); assert.doesNotMatch(html, /type="radio" name="method"/);
  assert.match(html, /Your Telegram or phone number/); assert.match(html, /name="reference"[^>]*value="@man_kh"/); // filled in from the profile
  assert.match(html, /No payment account is set up yet/);
  // a request needs a way to reach them, and a method that is on offer
  const bad = await topup(b, { method: 'manual', reference: 'x' });
  assert.equal(bad.status, 400); assert.match(bad.html, /how to reach you/);
  assert.equal((await topup(b, { method: 'aba', reference: 'TXN-1' })).status, 400); // ABA is not on
  const ok = await topup(b, { method: 'manual', amount: '10.00', reference: '@man_kh' });
  assert.equal(ok.status, 302);
  assert.equal(bal('man@gmail.com'), 0);
  const waiting = (await b.req('/wallet')).html;
  assert.match(waiting, /The shop will message you with the payment details\./); assert.match(waiting, /Bank transfer/);
  // the admin sees the contact to message, and approving credits the balance as usual
  const queue = (await a.req('/admin/payments')).html;
  assert.match(queue, /@man_kh/);
  await a.submit('/admin/payments', `/admin/topups/${db.prepare('SELECT id FROM topup_requests').get().id}/approve`, {});
  assert.equal(bal('man@gmail.com'), 1000);
});

test('a customer without a saved contact can type one; once an online account is on, the normal form comes back; admins and guests cannot decide requests', async () => {
  plain();
  const a = await admin();
  await a.submit('/admin/payments', null, { cod_enabled: '1', aba_enabled: '', aba_account: 'ABA 1' });
  const b = await customer();
  assert.match((await b.req('/wallet')).html, /name="reference"[^>]*value=""/);
  assert.equal((await topup(b, { method: 'manual', reference: '012345678' })).status, 302);
  await a.submit('/admin/payments', null, { cod_enabled: '1', aba_enabled: '1', aba_account: 'ABA 9' });
  const html = (await b.req('/wallet')).html;
  assert.match(html, /name="method" value="aba" checked/); assert.match(html, /ABA 9/); assert.match(html, /Payment reference \(filled in for you\)/);
  const g = browser();
  assert.equal((await g.req('/admin/topups/1/approve', { method: 'POST', form: {} })).status, 403); // no token
  assert.equal((await b.submit('/wallet', '/admin/topups/1/approve', {})).status, 403);
});

test('over-the-limit top-ups are refused when asked and when approved', async () => {
  plain();
  const b = await customer('Rich', 'rich@gmail.com');
  setBal('rich@gmail.com', 995000); // $9,950
  const r = await topup(b, { amount: '100.00' });
  assert.equal(r.status, 400); assert.match(r.html, /over \$10000\.00/);
  await topup(b, { amount: '40.00' });
  setBal('rich@gmail.com', 999000);
  const id = db.prepare('SELECT id FROM topup_requests').get().id;
  await (await admin()).submit('/admin/payments', `/admin/topups/${id}/approve`, {});
  assert.equal(bal('rich@gmail.com'), 999000); // nothing changed
  assert.equal(db.prepare('SELECT status FROM topup_requests').get().status, 'pending'); // and it is still waiting
});

// ---------------------------------------------------------------- paying with the balance
test('checkout offers the balance: disabled when it is not enough, with a way to top up', async () => {
  plain();
  const p = listProduct('Gem', ['g-1'], 500);
  const b = await customer('Pay', 'pay@gmail.com');
  await b.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  let html = (await b.req('/checkout')).html;
  assert.match(html, /value="wallet" disabled/); assert.match(html, /Not enough/); assert.match(html, /href="\/wallet\?amount=5\.00&for=cart">Top up/);
  assert.match(html, /value="aba" checked/);
  setBal('pay@gmail.com', 800);
  html = (await b.req('/checkout')).html;
  assert.match(html, /value="wallet" checked/); assert.match(html, /\$8\.00/); assert.match(html, /Paid straight away/);
  assert.doesNotMatch(html, /value="aba" checked/);
});

test('paying from the balance: the order is paid at once, the money is taken, and the code is delivered', async () => {
  plain();
  const p = listProduct('Gem', ['secret-1', 'secret-2'], 500);
  const b = await customer('Pay', 'pay2@gmail.com');
  setBal('pay2@gmail.com', 1200);
  const r = await pay(b, p, { qty: 2 }); // $10.00
  const id = orderId(r);
  assert.ok(id, `expected an order, got ${r.status} ${r.location}`);
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  assert.deepEqual([o.status, o.payment_method, o.total_cents, o.fee_cents, o.paid_by], ['paid', 'wallet', 1000, 0, null]);
  assert.ok(o.paid_at);
  assert.equal(bal('pay2@gmail.com'), 200);
  const led = db.prepare("SELECT * FROM wallet_log WHERE kind = 'spend'").get();
  assert.deepEqual([led.amount_cents, led.balance_after, led.ref], [-1000, 200, `order:${id}`]); // stored as the plain id; shown in today's number style
  assert.match((await b.req('/wallet')).html, new RegExp(`Order #${String(id).padStart(5, '0')}`));
  const html = (await b.req(`/orders/${id}`)).html;
  assert.match(html, /secret-1/); assert.match(html, /secret-2/);        // paid, so the customer sees the items
  assert.match(html, /Payment received: Account balance\./); assert.doesNotMatch(html, /Please send/);
  assert.match((await b.req('/wallet')).html, /Order payment/);
  // it shows in Transactions, with no admin as the checker, and in the payment monitor
  const a = await admin();
  assert.match((await a.req('/admin/transactions?method=wallet')).html, new RegExp(`/orders/${id}"`));
  assert.match((await a.req('/admin/payments')).html, /Account balance/);
});

test('not enough balance: refused, nothing is taken, no order is made, stock is untouched', async () => {
  plain();
  const p = listProduct('Gem', ['x-1', 'x-2'], 500);
  const b = await customer('Poor', 'poor@gmail.com');
  setBal('poor@gmail.com', 300);
  const r = await pay(b, p);
  assert.equal(r.status, 400); assert.match(r.html, /balance is not enough/);
  assert.equal(bal('poor@gmail.com'), 300);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(p).stock, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wallet_log').get().n, 0);
});

test('a physical order can be paid from the balance too (delivery fee included)', async () => {
  plain();
  const p = parcel(500);
  const b = await customer('Phys', 'phys@gmail.com');
  setBal('phys@gmail.com', 1000);
  const r = await pay(b, p, { physical: true }); // Kampot: $3.00 delivery -> $8.00
  const id = orderId(r);
  assert.ok(id);
  assert.equal(bal('phys@gmail.com'), 200);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(id).status, 'paid');
  // $2.00 would not have covered it: refused with the exact total
  const short = await pay(b, parcel(500), { physical: true });
  assert.equal(short.status, 400); assert.equal(bal('phys@gmail.com'), 200);
});

test('a cancelled balance order gives the money back, once', async () => {
  plain();
  const p = listProduct('Gem', ['r-1'], 700);
  const b = await customer('Ref', 'ref@gmail.com');
  setBal('ref@gmail.com', 1000);
  const id = orderId(await pay(b, p));
  assert.equal(bal('ref@gmail.com'), 300);
  const a = await admin();
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status: 'cancelled' });
  assert.equal(bal('ref@gmail.com'), 1000);
  const refund = db.prepare("SELECT * FROM wallet_log WHERE kind = 'refund'").get();
  assert.deepEqual([refund.amount_cents, refund.admin_id], [700, uid('boss@shop.com')]);
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status: 'cancelled' }); // again
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status: 'paid' });      // a cancelled order cannot change
  assert.equal(bal('ref@gmail.com'), 1000);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wallet_log WHERE kind = 'refund'").get().n, 1);
  // the delivered code is not put back on sale (it may have been seen)
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(p).stock, 0);
});

test('cancelling other kinds of paid orders does not touch the balance; an order set back to pending is refunded when the customer cancels', async () => {
  plain();
  const p = listProduct('Gem', ['q-1', 'q-2'], 500);
  const b = await customer('Back', 'back@gmail.com');
  const a = await admin();
  const abaOrder = orderId(await pay(b, p, { payment: 'aba' }));
  await a.submit(`/orders/${abaOrder}`, `/admin/orders/${abaOrder}/status`, { status: 'paid' });
  await a.submit(`/orders/${abaOrder}`, `/admin/orders/${abaOrder}/status`, { status: 'cancelled' });
  assert.equal(bal('back@gmail.com'), 0);
  setBal('back@gmail.com', 600);
  const id = orderId(await pay(b, p));
  assert.equal(bal('back@gmail.com'), 100);
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status: 'pending' });
  await b.submit(`/orders/${id}`, `/orders/${id}/cancel`, {});
  assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(id).status, 'cancelled');
  assert.equal(bal('back@gmail.com'), 600);
});

// ---------------------------------------------------------------- the admin side
test('Customers list and page show balance and the details people gave', async () => {
  plain();
  const b = await customer('Detail <i>Dee</i>', 'dee@gmail.com', { phone: '012345678', contact: '@dee' });
  await b.submit('/account', null, { name: 'Detail <i>Dee</i>', phone: '012345678', contact: '@dee', province: 'Siem Reap', address: 'Pub Street 1' });
  setBal('dee@gmail.com', 2550);
  const a = await admin();
  const list = (await a.req('/admin/customers')).html;
  assert.match(list, /<th>Balance<\/th>/); assert.match(list, /\$25\.50/);
  const id = uid('dee@gmail.com');
  const html = (await a.req(`/admin/customers/${id}`)).html;
  for (const re of [/012345678/, /@dee/, /Siem Reap/, /Pub Street 1/, /Account balance/, /\$25\.50/, /Change the balance/, /Balance history/]) assert.match(html, re);
  assert.match(html, /Detail &lt;i&gt;Dee&lt;\/i&gt;/); assert.doesNotMatch(html, /Detail <i>/);
});

test('admin can add to or take from a balance, with a required reason; the customer sees it; it is logged', async () => {
  plain();
  const b = await customer('Adj', 'adj@gmail.com');
  const a = await admin();
  const id = uid('adj@gmail.com');
  const go = (fields) => a.submit(`/admin/customers/${id}`, `/admin/customers/${id}/balance`, fields);
  await go({ type: 'credit', amount: '15.00', note: 'Welcome gift' });
  assert.equal(bal('adj@gmail.com'), 1500);
  await go({ type: 'debit', amount: '4.00', note: 'Fixing a mistake' });
  assert.equal(bal('adj@gmail.com'), 1100);
  for (const f of [{ type: 'credit', amount: '5.00', note: '' }, { type: 'credit', amount: '5.00', note: 'ab' }, { type: 'credit', amount: '0', note: 'zero' }, { type: 'credit', amount: 'abc', note: 'text' },
    { type: 'debit', amount: '50.00', note: 'too much' }, { type: 'credit', amount: '99999.00', note: 'too big' }]) {
    await go(f);
    assert.equal(bal('adj@gmail.com'), 1100, JSON.stringify(f));
  }
  const hist = (await b.req('/wallet')).html;
  assert.match(hist, /Welcome gift/); assert.match(hist, /Fixing a mistake/); assert.match(hist, /Change by the shop/);
  assert.match(hist, /<strong>−\$4\.00<\/strong>/); assert.match(hist, /<strong>\+\$15\.00<\/strong>/);
  const act = (await a.req('/admin/activity?group=customers')).html;
  assert.match(act, /Changed the balance of adj@gmail\.com by \+\$15\.00: Welcome gift/);
  assert.match(act, /by −\$4\.00: Fixing a mistake/);
  assert.equal((await (await customer()).submit('/wallet', `/admin/customers/${id}/balance`, { type: 'credit', amount: '5', note: 'hack' })).status, 403);
  assert.equal(bal('adj@gmail.com'), 1100);
});

test('the database itself refuses a negative balance', () => {
  plain();
  db.prepare("INSERT INTO users (email, name, created_at) VALUES ('neg@x.com', 'N', 1)").run();
  assert.throws(() => db.prepare("UPDATE users SET balance_cents = -1 WHERE email = 'neg@x.com'").run(), /constraint/i);
});

test('Home shows the balance to a logged-in customer; the pages are in Khmer', async () => {
  plain();
  const b = await customer('Kh', 'kh@gmail.com');
  setBal('kh@gmail.com', 1234);
  assert.match((await b.req('/')).html, /href="\/wallet">Balance: <strong>\$12\.34<\/strong>/);
  const k = browser('km');
  await k.submit('/register', null, { name: 'Khmer', email: 'km1@gmail.com', password: pw, confirm: pw });
  for (const [p, word] of [['/account', 'ព័ត៌មានរបស់អ្នក'], ['/wallet', 'បញ្ចូលលុយទៅសមតុល្យរបស់អ្នក']]) {
    const html = (await k.req(p)).html;
    assert.match(html, /<html lang="km">/); assert.match(html, new RegExp(word), p);
  }
  const a = await admin('km');
  const id = uid('km1@gmail.com');
  assert.match((await a.req(`/admin/customers/${id}`)).html, /ផ្លាស់ប្តូរសមតុល្យ/);
  assert.match((await a.req('/admin/payments')).html, /សំណើបញ្ចូលលុយ/);
});

// ---------------------------------------------------------------- the top-up flow: steps, quick amounts, "your cart needs..."
test('the top-up page shows three steps, quick amounts with one recommended, and the right step is highlighted', async () => {
  plain();
  const b = await customer('Flow', 'flow@gmail.com');
  let html = (await b.req('/wallet')).html;
  assert.match(html, /class="tracker" aria-label="Top-up steps"/);
  const steps = (h) => [...h.matchAll(/<li class="(\w*)"><span class="dot-n">[^<]*<\/span><span>([^<]+)<\/span>/g)].map((m) => `${m[2]}:${m[1] || '-'}`);
  assert.deepEqual(steps(html), ['Choose an amount:now', 'Send the money:-', 'The shop confirms:-']);
  const chips = [...html.matchAll(/data-amount="([\d.]+)"/g)].map((m) => m[1]);
  assert.deepEqual(chips, ['5.00', '10.00', '20.00', '50.00']);
  assert.match(html, /data-amount="10\.00">\$10<small>Recommended<\/small>/);
  assert.equal((html.match(/<small>Recommended<\/small>/g) || []).length, 1);
  assert.doesNotMatch(html, /Next step/);
  // after sending a request the flow moves on and says what to do
  await topup(b, { amount: '15.00', reference: 'TXN-FLOW' });
  html = (await b.req('/wallet')).html;
  assert.deepEqual(steps(html), ['Choose an amount:done', 'Send the money:done', 'The shop confirms:now']);
  assert.match(html, /Next step/);
  assert.match(html, /Your request for \$15\.00 is waiting for the shop to confirm it \(ABA Pay \/ KHQR, reference TXN-FLOW\)/);
  assert.match(html, /If you have not sent the money yet, send \$15\.00 to:[\s\S]*ABA 000 111 222 - Demo/);
  // once approved it is back to the start
  await (await admin()).submit('/admin/payments', `/admin/topups/${db.prepare('SELECT id FROM topup_requests').get().id}/approve`, {});
  assert.deepEqual(steps((await b.req('/wallet')).html), ['Choose an amount:now', 'Send the money:-', 'The shop confirms:-']);
});

test('from checkout, "Top up" fills in what the cart is missing and says so', async () => {
  plain();
  const p = listProduct('Gem', ['g-1'], 750); // $7.50
  const b = await customer('Need', 'need@gmail.com');
  setBal('need@gmail.com', 200); // $2.00: $5.50 short -> $6.00
  await b.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  const co = (await b.req('/checkout')).html;
  assert.match(co, /href="\/wallet\?amount=6\.00&for=cart">Top up/);
  const html = (await b.req('/wallet?amount=6.00&for=cart')).html;
  assert.match(html, /name="amount"[^>]*value="6\.00"/);
  assert.match(html, /Your cart needs \$6\.00 more to pay with your balance/);
  assert.match(html, /data-amount="6\.00">\$6<small>For your cart<\/small>/);
  assert.doesNotMatch(html, /<small>Recommended<\/small>/); // the cart amount is the recommendation now
  // without the cart flag it is just a prefilled amount; nonsense is ignored
  assert.doesNotMatch((await b.req('/wallet?amount=6.00')).html, /Your cart needs/);
  for (const bad of ['abc', '0.10', '99999', '"><script>', '-5']) {
    const h = (await b.req(`/wallet?amount=${encodeURIComponent(bad)}&for=cart`)).html;
    assert.doesNotMatch(h, /Your cart needs|<script>/, bad);
    assert.match(h, /name="amount"[^>]*value=""/, bad);
  }
});

test('the quick-amount buttons are wired by the page script, and the top-up flow is in Khmer', async () => {
  plain();
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /quick-amounts/); assert.match(js, /data-amount/);
  const k = browser('km');
  await k.submit('/register', null, { name: 'Kh', email: 'khflow@gmail.com', password: pw, confirm: pw });
  const html = (await k.req('/wallet')).html;
  assert.match(html, /ជំហានបញ្ចូលលុយ/); assert.match(html, /ណែនាំ/); assert.match(html, /ជ្រើសរើសចំនួនទឹកប្រាក់/);
});

// ---------------------------------------------------------------- the payment reference fills itself in
test('the reference box comes with a ready code, the page script fills it when an amount is chosen, and it can be overwritten', async () => {
  plain();
  const b = await customer('Auto', 'auto@gmail.com');
  const html = (await b.req('/wallet')).html;
  const code = /name="reference"[^>]*data-auto-ref data-code="(TOPUP-[A-HJ-NP-Z2-9]{6})"/.exec(html)?.[1];
  assert.ok(code, 'a code such as TOPUP-7K3QX2 is on the page');
  assert.match(html, /Write this reference in the note of your payment/);
  assert.doesNotMatch(html, /name="reference"[^>]*required/); // it fills itself in, so it is not a thing to remember
  // every visit offers a fresh, different code
  const code2 = /data-code="(TOPUP-[A-Z2-9]{6})"/.exec((await b.req('/wallet')).html)[1];
  assert.notEqual(code, code2);
  // the script: fills the box when an amount is picked or typed, and stops once the customer writes their own
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /data-auto-ref/); assert.match(js, /data-code/); assert.match(js, /typed/);
});

test('a top-up sent with the suggested code, a typed transaction ID, or nothing at all is accepted; nothing is empty', async () => {
  plain();
  const b = await customer('Ref', 'ref1@gmail.com');
  assert.equal((await topup(b, { reference: 'TOPUP-ABC234' })).status, 302);          // the suggested code
  assert.equal((await topup(b, { reference: 'ABA-TXN-998877' })).status, 302);        // their own transaction ID
  assert.equal((await topup(b, { reference: '' })).status, 302);                       // no script: the server makes one
  const refs = db.prepare('SELECT reference FROM topup_requests ORDER BY id').all().map((r) => r.reference);
  assert.deepEqual(refs.slice(0, 2), ['TOPUP-ABC234', 'ABA-TXN-998877']);
  assert.match(refs[2], /^TOPUP-[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(new Set(refs).size, 3);
  // too short or too long is still refused (only a missing one is made for them)
  const bad = await customer('Ref2', 'ref2@gmail.com');
  assert.equal((await topup(bad, { reference: 'ab' })).status, 400);
  assert.equal((await topup(bad, { reference: 'x'.repeat(101) })).status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM topup_requests WHERE user_id = ?").get(uid('ref2@gmail.com')).n, 0);
  // the admin sees the reference to match against the payment note
  const queue = (await (await admin()).req('/admin/payments')).html;
  assert.match(queue, new RegExp(refs[2]));
});

test('the reference hint is in Khmer too', async () => {
  plain();
  const k = browser('km');
  await k.submit('/register', null, { name: 'Kh', email: 'khref@gmail.com', password: pw, confirm: pw });
  assert.match((await k.req('/wallet')).html, /លេខយោងការទូទាត់/);
});

// ---------------------------------------------------------------- buttons on the account pages
test('the balance page has a Back to Account button and a Top up button; Account has real buttons too', async () => {
  plain();
  const b = await customer('Btn', 'btn@gmail.com');
  const w = (await b.req('/wallet')).html;
  assert.match(w, /<p class="back-row"><a class="btn ghost small" href="\/account">← Account<\/a><\/p>/);
  assert.ok(w.indexOf('class="back-row"') < w.indexOf('<h1>Account balance</h1>'), 'the back button is at the top');
  assert.match(w, /<a class="btn small" href="#topup">Top up<\/a>/);
  assert.match(w, /<section class="card topup-card" id="topup">/); // the button lands on the form
  assert.match(w, /<a class="btn ghost small" href="\/shop">Go shopping<\/a>/);
  const a = (await b.req('/account')).html;
  assert.match(a, /<a class="btn small stat-btn" href="\/wallet">Top up<\/a>/);
  assert.match(a, /<a class="btn ghost small stat-btn" href="\/orders">View orders<\/a>/);
  const k = browser('km');
  await k.submit('/register', null, { name: 'Kh', email: 'khbtn@gmail.com', password: pw, confirm: pw });
  assert.match((await k.req('/wallet')).html, /← គណនី/);
});

// ---------------------------------------------------------------- numbering (order numbers and top-up references)
test('Settings lets the admin change how order numbers and top-up references look; it applies everywhere at once', async () => {
  plain();
  const p = listProduct('Num', ['n-1', 'n-2', 'n-3'], 500);
  const c = await customer('Num', 'num@gmail.com');
  setBal('num@gmail.com', 3000);
  const id1 = orderId(await pay(c, p));
  const a = await admin();
  // before: the usual look
  assert.match((await c.req(`/orders/${id1}`)).html, new RegExp(`Order #${String(id1).padStart(5, '0')}`));
  const page = (await a.req('/admin/sequence')).html;
  assert.match(page, /name="order_prefix"[^>]*value="#"/); assert.match(page, /name="order_digits"[^>]*value="5"/); assert.match(page, /name="topup_prefix"[^>]*value="TOPUP-"/);
  assert.match(page, /<strong id="ex-order">#00042<\/strong>/);
  const r = await a.submit('/admin/sequence', null, { order_prefix: 'SK-', order_digits: '6', topup_prefix: 'sk-top-' });
  assert.equal(r.location, '/admin/sequence');
  const n = String(id1).padStart(6, '0');
  // the same order now shows the new look in the customer's pages, the admin's lists, the ledger and the activity log
  assert.match((await c.req(`/orders/${id1}`)).html, new RegExp(`Order SK-${n}`));
  assert.match((await c.req('/orders')).html, new RegExp(`SK-${n}`));
  assert.match((await c.req('/wallet')).html, new RegExp(`Order SK-${n}`));
  assert.match((await a.req('/admin/orders')).html, new RegExp(`SK-${n}`));
  assert.match((await a.req('/admin/transactions')).html + (await a.req('/admin/customers/' + uid('num@gmail.com'))).html, new RegExp(`SK-${n}`));
  await a.submit(`/orders/${id1}`, `/admin/orders/${id1}/status`, { status: 'shipped' });
  assert.match((await a.req('/admin/activity')).html, new RegExp(`Changed order SK-${n} from Paid to Shipped`));
  assert.match((await a.req('/admin/activity')).html, /Changed the sequence: orders like SK-000042, top-up references like SK-TOP-7K3QX2/);
  // new orders follow it too, and the stored number is still just the id
  const id2 = orderId(await pay(c, p));
  assert.equal(id2, id1 + 1);
  assert.match((await c.req(`/orders/${id2}`)).html, new RegExp(`SK-${String(id2).padStart(6, '0')}`));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE id = ?').get(id2).n, 1);
  // top-up references use the new prefix
  const w = (await c.req('/wallet')).html;
  assert.match(w, /data-code="SK-TOP-[A-HJ-NP-Z2-9]{6}"/);
  assert.equal((await topup(c, { reference: '' })).status, 302);
  assert.match(db.prepare('SELECT reference FROM topup_requests').get().reference, /^SK-TOP-[A-HJ-NP-Z2-9]{6}$/);
  // it survives a restart (it is saved in the database), and can be put back
  assert.deepEqual([...db.prepare("SELECT key, value FROM settings WHERE key LIKE 'num.%' ORDER BY key").all().map((x) => `${x.key}=${x.value}`)],
    ['num.order_digits=6', 'num.order_prefix=SK-', 'num.topup_prefix=SK-TOP-']);
  await a.submit('/admin/sequence', null, { order_prefix: '#', order_digits: '5', topup_prefix: 'TOPUP-' });
  assert.match((await c.req(`/orders/${id1}`)).html, new RegExp(`Order #${String(id1).padStart(5, '0')}`));
});

test('numbering settings are checked; nothing is saved when something is wrong; admins only', async () => {
  plain();
  const a = await admin();
  const before = JSON.stringify(db.prepare("SELECT key, value FROM settings WHERE key LIKE 'num.%'").all());
  for (const [form, msg] of [
    [{ order_prefix: '<b>', order_digits: '5', topup_prefix: 'TOPUP-' }, /up to 8 letters, digits/],
    [{ order_prefix: 'TOOLONGPREFIX', order_digits: '5', topup_prefix: 'TOPUP-' }, /up to 8 letters/],
    [{ order_prefix: '#', order_digits: '0', topup_prefix: 'TOPUP-' }, /from 1 to 8/],
    [{ order_prefix: '#', order_digits: '9', topup_prefix: 'TOPUP-' }, /from 1 to 8/],
    [{ order_prefix: '#', order_digits: 'abc', topup_prefix: 'TOPUP-' }, /from 1 to 8/],
    [{ order_prefix: '#', order_digits: '5', topup_prefix: 'X' }, /2 to 10 letters/],
    [{ order_prefix: '#', order_digits: '5', topup_prefix: '<script>' }, /2 to 10 letters/],
  ]) {
    const r = await a.submit('/admin/sequence', null, form);
    assert.equal(r.status, 400, JSON.stringify(form)); assert.match(r.html, msg);
    assert.doesNotMatch(r.html, /<script>alert|<b>/);
  }
  assert.equal(JSON.stringify(db.prepare("SELECT key, value FROM settings WHERE key LIKE 'num.%'").all()), before);
  // an empty prefix is allowed (just the digits)
  await a.submit('/admin/sequence', null, { order_prefix: '', order_digits: '3', topup_prefix: 'TOPUP-' });
  const c = await customer();
  const p = listProduct('Plain', ['p-1'], 100);
  setBal('' + ((await db.prepare('SELECT email FROM users ORDER BY id DESC LIMIT 1').get()).email), 500);
  const id = orderId(await pay(c, p));
  assert.match((await c.req(`/orders/${id}`)).html, new RegExp(`Order ${String(id).padStart(3, '0')}<`));
  assert.equal((await c.req('/admin/sequence')).status, 403);
  assert.equal((await browser().req('/admin/sequence')).location, '/login');
  assert.equal((await c.submit('/wallet', '/admin/sequence', { order_prefix: 'X', order_digits: '5', topup_prefix: 'XX' })).status, 403);
  await a.submit('/admin/sequence', null, { order_prefix: '#', order_digits: '5', topup_prefix: 'TOPUP-' });
});

test('the Sequence page is in Khmer and the live example script is on the page', async () => {
  plain();
  const a = await admin('km');
  const html = (await a.req('/admin/sequence')).html;
  assert.match(html, /<html lang="km">/); assert.match(html, /រក្សាទុកលំដាប់លេខ/); assert.match(html, /លេខបញ្ជាទិញចាប់ផ្តើមដោយ/);
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /data-numbering/); assert.match(js, /ex-order/);
});

// ---------------------------------------------------------------- a Back button on every sub-page
test('every page opened from a menu or a button starts with a Back button to where it belongs', async () => {
  plain();
  const p = listProduct('Back', ['b-1'], 500);
  const cat = Number(db.prepare("INSERT INTO categories (name, created_at) VALUES ('Games', 1)").run().lastInsertRowid);
  db.prepare('UPDATE products SET category_id = ? WHERE id = ?').run(cat, p);
  const c = await customer('Back', 'back1@gmail.com');
  setBal('back1@gmail.com', 5000);
  const a = await admin();
  const back = (html) => [...html.matchAll(/<p class="back-row">([\s\S]*?)<\/p>/g)].map((m) => [...m[1].matchAll(/<a class="btn ghost small" href="([^"]+)">([^<]+)<\/a>/g)].map((x) => `${x[2]}>${x[1]}`));
  const first = async (who, path) => back((await who.req(path)).html)[0];
  // admin pages that are not in the bottom menu
  for (const [path, expected] of [
    ['/admin/sequence', ['← More>/admin/more']], ['/admin/payments', ['← More>/admin/more']], ['/admin/transactions', ['← More>/admin/more']],
    ['/admin/delivery', ['← More>/admin/more']], ['/admin/activity', ['← More>/admin/more']],
    ['/admin/refunds', ['← More>/admin/more']], ['/admin/reports', ['← More>/admin/more']], ['/admin/customers', ['← More>/admin/more']],
    ['/admin/categories', ['← Products>/admin/products']], ['/admin/products/new', ['← Products>/admin/products']],
    [`/admin/products/${p}/edit`, ['← Products>/admin/products']], [`/admin/products/${p}/items`, ['← Products>/admin/products', 'Digital Inventory>/admin/inventory']],
    [`/admin/categories/${cat}/edit`, ['← Categories>/admin/categories']], [`/admin/customers/${uid('back1@gmail.com')}`, ['← Customers>/admin/customers']],
  ]) assert.deepEqual(await first(a, path), expected, path);
  // customer pages
  await c.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  for (const [path, expected] of [
    ['/wallet', ['← Account>/account']], ['/checkout', ['← Cart>/cart']],
    [`/shop/${p}`, ['← All products>/shop', `Games>/shop?category=${cat}`]],
  ]) assert.deepEqual(await first(c, path), expected, path);
  const o = orderId(await confirmPay(c, checkoutFields('wallet', false)));
  assert.ok(o);
  assert.deepEqual(await first(c, `/orders/${o}`), ['← My orders>/orders']);
  assert.deepEqual(await first(a, `/orders/${o}`), ['← All orders>/admin/orders']);
  // the menu pages themselves have none (they are one tap away in the bottom menu)
  for (const path of ['/admin', '/admin/orders', '/admin/products', '/admin/inventory', '/admin/more']) assert.equal(await first(a, path), undefined, path);
  for (const path of ['/', '/shop', '/cart', '/orders', '/account']) assert.equal(await first(c, path), undefined, path);
  const k = await admin('km');
  assert.match((await k.req('/admin/sequence')).html, /← ច្រើនទៀត/);
});

// ---------------------------------------------------------------- confirm before paying from the balance
test('Place order with the balance only shows a review page: nothing is paid, reserved or created', async () => {
  plain();
  const p = listProduct('Review', ['r-1', 'r-2'], 500);
  const b = await customer('Rev', 'rev@gmail.com');
  setBal('rev@gmail.com', 2000);
  await b.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  const first = await b.submit('/checkout', null, checkoutFields('wallet', false));
  assert.equal(first.status, 200);
  assert.match(first.html, /<h1>Confirm your order<\/h1>/);
  assert.match(first.html, /Nothing is paid until you press Confirm and pay/);
  assert.match(first.html, /Balance now[\s\S]*\$20\.00/); assert.match(first.html, /−\$5\.00/); assert.match(first.html, /Balance after[\s\S]*\$15\.00/);
  assert.match(first.html, /name="step" value="confirm">Confirm and pay \$5\.00</); assert.match(first.html, /name="step" value="edit"/);
  assert.match(first.html, /name="expect" value="500"/);
  // nothing happened yet
  assert.equal(bal('rev@gmail.com'), 2000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wallet_log').get().n, 0);
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(p).stock, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_items WHERE order_id IS NOT NULL').get().n, 0);
  // pressing it again (or leaving) still pays nothing: the cart is intact
  assert.equal((await b.submit('/checkout', null, checkoutFields('wallet', false))).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  // only "Confirm and pay" pays, once
  const paid = await b.req('/checkout', { method: 'POST', form: { _csrf: b.csrf(first.html), ...checkoutFields('wallet', false), step: 'confirm', expect: '500' } });
  const id = orderId(paid);
  assert.ok(id);
  assert.equal(bal('rev@gmail.com'), 1500);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(id).status, 'paid');
  // a second press of the same confirm button finds an empty cart and pays nothing more
  const again = await b.req('/checkout', { method: 'POST', form: { _csrf: b.csrf(first.html), ...checkoutFields('wallet', false), step: 'confirm', expect: '500' } });
  assert.equal(again.location, '/cart');
  assert.equal(bal('rev@gmail.com'), 1500); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
});

test('a confirm cannot skip the review, and cannot pay a different total from the one that was shown', async () => {
  plain();
  const p = listProduct('Skip', ['s-1', 's-2'], 500);
  const b = await customer('Skip', 'skip@gmail.com');
  setBal('skip@gmail.com', 3000);
  await b.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  // confirm with the wrong amount (the cart changed in another tab): back to the review with the new total, nothing paid
  const csrf = b.csrf((await b.req('/checkout')).html);
  const stale = await b.req('/checkout', { method: 'POST', form: { _csrf: csrf, ...checkoutFields('wallet', false), step: 'confirm', expect: '100' } });
  assert.equal(stale.status, 200); assert.match(stale.html, /The total changed/); assert.match(stale.html, /name="expect" value="500"/);
  assert.equal(bal('skip@gmail.com'), 3000); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  // confirm with no amount at all
  const none = await b.req('/checkout', { method: 'POST', form: { _csrf: csrf, ...checkoutFields('wallet', false), step: 'confirm' } });
  assert.equal(none.status, 200); assert.match(none.html, /The total changed/); assert.equal(bal('skip@gmail.com'), 3000);
  // an unknown step is just the first step
  const odd = await b.req('/checkout', { method: 'POST', form: { _csrf: csrf, ...checkoutFields('wallet', false), step: 'pay-now', expect: '500' } });
  assert.equal(odd.status, 200); assert.equal(bal('skip@gmail.com'), 3000);
  // not enough balance is still refused before the review
  setBal('skip@gmail.com', 100);
  const poor = await b.submit('/checkout', null, checkoutFields('wallet', false));
  assert.equal(poor.status, 400); assert.match(poor.html, /balance is not enough/);
  // a physical order: the review shows the delivery fee in the total
  setBal('skip@gmail.com', 3000);
  await b.submit('/cart', '/cart/update', { product_id: String(p), qty: '0' });
  const parcelId = parcel(500);
  await b.submit('/shop', '/cart/add', { product_id: String(parcelId), qty: '1' });
  const rev = await b.submit('/checkout', null, checkoutFields('wallet', true)); // Kampot: $3.00 delivery
  assert.match(rev.html, /name="expect" value="800"/); assert.match(rev.html, /−\$8\.00/); assert.match(rev.html, /Kampot/);
});

test('"Edit order" goes back to the form with everything still filled in, and pays nothing; other methods are unchanged', async () => {
  plain();
  const p = listProduct('Edit', ['e-1', 'e-2'], 500);
  const b = await customer('Edit', 'editor@gmail.com');
  setBal('editor@gmail.com', 3000);
  await b.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  const review = await b.submit('/checkout', null, { ...checkoutFields('wallet', false), contact: '@keep_me', note: 'please hurry' });
  const csrf = b.csrf(review.html);
  const edit = await b.req('/checkout', { method: 'POST', form: { _csrf: csrf, ...checkoutFields('wallet', false), contact: '@keep_me', note: 'please hurry', step: 'edit' } });
  assert.equal(edit.status, 200); assert.match(edit.html, /<h1>Checkout<\/h1>/);
  assert.match(edit.html, /name="contact"[^>]*value="@keep_me"/); assert.match(edit.html, /please hurry/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0); assert.equal(bal('editor@gmail.com'), 3000);
  // ABA (not the balance) still places the order in one step, as before: it takes no money
  const aba = await b.submit('/checkout', null, checkoutFields('aba', false));
  const id = orderId(aba);
  assert.ok(id); assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(id).status, 'pending');
  assert.equal(bal('editor@gmail.com'), 3000);
});

test('the review page escapes what was typed, has the back button, is in Khmer, and its Confirm button switches off after one press', async () => {
  plain();
  const p = listProduct('Esc', ['x-1'], 500);
  const b = await customer('Esc', 'esc1@gmail.com');
  setBal('esc1@gmail.com', 2000);
  await b.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  const r = await b.submit('/checkout', null, { ...checkoutFields('wallet', false), name: '<script>alert(1)</script>', note: '"><img src=x>' });
  assert.doesNotMatch(r.html, /<script>alert|<img src=x/); assert.match(r.html, /&lt;script&gt;/);
  assert.match(r.html, /<p class="back-row"><a class="btn ghost small" href="\/checkout">← Back to checkout<\/a><\/p>/);
  assert.match(r.html, /<form method="post" action="\/checkout" class="confirm-form" data-once>/);
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /data-once/); assert.match(js, /data-sent/);
  const k = browser('km');
  await k.submit('/register', null, { name: 'Kh', email: 'khconf@gmail.com', password: pw, confirm: pw });
  setBal('khconf@gmail.com', 2000);
  await k.submit('/shop', '/cart/add', { product_id: String(p), qty: '1' });
  const kr = await k.submit('/checkout', null, checkoutFields('wallet', false));
  assert.match(kr.html, /បញ្ជាក់ការបញ្ជាទិញរបស់អ្នក/); assert.match(kr.html, /បញ្ជាក់ និងបង់/);
});

test('the page is called Sequence everywhere; the old Settings address forwards to it', async () => {
  plain();
  const a = await admin();
  const more = (await a.req('/admin/more')).html;
  assert.match(more, /<li><a href="\/admin\/sequence"><span>Sequence<\/span>/);
  assert.doesNotMatch(more, />Settings</);
  const old = await a.req('/admin/settings');
  assert.equal(old.status, 302); assert.equal(old.location, '/admin/sequence');
  assert.equal((await browser().req('/admin/settings')).location, '/login'); // guests are still stopped first
  const html = (await a.req('/admin/sequence')).html;
  assert.match(html, /<title>Sequence · SELLING KH<\/title>/); assert.match(html, /<h1>Sequence<\/h1>/);
  assert.match(html, /<h2>Numbering<\/h2>/); assert.match(html, />Save sequence</); assert.match(html, /action="\/admin\/sequence"/);
  assert.doesNotMatch(html, /<h1>Settings<\/h1>|Save settings/);
  assert.match(html.match(/<nav class="bottom"[\s\S]*?<\/nav>/)[0], /href="\/admin\/more" aria-current="page"/); // More stays highlighted
  const k = await admin('km');
  assert.match((await k.req('/admin/sequence')).html, /<h1>លំដាប់លេខ<\/h1>/);
});

// ---------------------------------------------------------------- the lifetime top-up bonus (5% by default)
test('by default every top-up carries a 5% lifetime bonus, shown before the customer asks', async () => {
  fresh();
  const b = await customer('Bonus', 'bonus@gmail.com');
  const html = (await b.req('/wallet')).html;
  assert.match(html, /<span class="promo-badge">\+5%<\/span> Lifetime promotion: get 5% extra on every top-up\./);
  assert.match(html, /<p class="bonus-line" data-bonus-bp="500" data-text="You pay \{pay\} and get \{get\} in your balance, including \{bonus\} bonus\." hidden><\/p>/);
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /bonus-line/); assert.match(js, /data-bonus-bp/);
});

test('approving a $10 top-up credits $10.50: the amount and the bonus, as two lines in the history', async () => {
  fresh();
  const b = await customer('Five', 'five@gmail.com');
  await topup(b, { amount: '10.00', reference: 'TXN-B' });
  const req = db.prepare('SELECT * FROM topup_requests').get();
  assert.deepEqual([req.bonus_bp, req.bonus_cents], [500, 0]); // promised 5%, nothing credited yet
  assert.equal(bal('five@gmail.com'), 0);
  // the customer sees the promise while it waits, and the admin sees what will be credited
  const waiting = (await b.req('/wallet')).html;
  assert.match(waiting, /\+\$0\.50 bonus/); assert.match(waiting, /You will get \$0\.50 extra when it is approved/);
  const a = await admin();
  assert.match((await a.req('/admin/payments')).html, /\$10\.00<\/strong><div class="muted-sm">\+\$0\.50 bonus<\/div>/);
  await a.submit('/admin/payments', `/admin/topups/${req.id}/approve`, {});
  assert.equal(bal('five@gmail.com'), 1050);
  const rows = db.prepare('SELECT kind, amount_cents, balance_after, ref FROM wallet_log ORDER BY id').all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { kind: 'topup', amount_cents: 1000, balance_after: 1000, ref: `Top-up request #${req.id}` },
    { kind: 'bonus', amount_cents: 50, balance_after: 1050, ref: 'bonus:500' },
  ]);
  assert.equal(db.prepare('SELECT bonus_cents FROM topup_requests').get().bonus_cents, 50);
  const hist = (await b.req('/wallet')).html;
  assert.match(hist, /Top-up bonus/); assert.match(hist, /5% lifetime top-up bonus/); assert.match(hist, /<strong>\+\$0\.50<\/strong>/);
  assert.match((await a.req('/admin/activity')).html, /Approved a top-up of \$10\.00 \(\+\$0\.50 bonus\) for five@gmail\.com/);
  // it applies to every later top-up too: that is what makes it lifetime
  await topup(b, { amount: '20.00', reference: 'TXN-C' });
  await a.submit('/admin/payments', `/admin/topups/${db.prepare('SELECT MAX(id) AS id FROM topup_requests').get().id}/approve`, {});
  assert.equal(bal('five@gmail.com'), 1050 + 2100);
});

test('the bonus is paid once, even if approved twice at the same moment', async () => {
  fresh();
  const b = await customer('Once', 'once5@gmail.com');
  await topup(b, { amount: '100.00' });
  const id = db.prepare('SELECT id FROM topup_requests').get().id;
  const a1 = await admin(); const a2 = await admin();
  const t1 = a1.csrf((await a1.req('/admin/payments')).html); const t2 = a2.csrf((await a2.req('/admin/payments')).html);
  await Promise.all([a1.req(`/admin/topups/${id}/approve`, { method: 'POST', form: { _csrf: t1 } }), a2.req(`/admin/topups/${id}/approve`, { method: 'POST', form: { _csrf: t2 } })]);
  assert.equal(bal('once5@gmail.com'), 10500);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wallet_log WHERE kind = 'bonus'").get().n, 1);
});

test('the admin can change the percentage or turn it off; a waiting request keeps the bonus it was shown', async () => {
  fresh();
  const a = await admin();
  const b = await customer('Change', 'change@gmail.com');
  await topup(b, { amount: '10.00', reference: 'OLD-5' });            // made at 5%
  const r = await a.submit('/admin/promotions', null, { enabled: '1', pct: '10' });
  assert.equal(r.location, '/admin/promotions');
  assert.match((await b.req('/wallet')).html, /get 10% extra/);
  await topup(b, { amount: '10.00', reference: 'NEW-10' });           // made at 10%
  const [first, second] = db.prepare('SELECT id, bonus_bp FROM topup_requests ORDER BY id').all();
  assert.deepEqual([first.bonus_bp, second.bonus_bp], [500, 1000]);
  await a.submit('/admin/payments', `/admin/topups/${first.id}/approve`, {});
  assert.equal(bal('change@gmail.com'), 1050);                          // the old request keeps 5%
  await a.submit('/admin/payments', `/admin/topups/${second.id}/approve`, {});
  assert.equal(bal('change@gmail.com'), 1050 + 1100);
  // off: new requests carry no bonus, and the page says nothing about one
  await a.submit('/admin/promotions', null, { pct: '10' }); // checkbox unticked
  assert.doesNotMatch((await b.req('/wallet')).html, /Lifetime promotion|bonus-line/);
  await topup(b, { amount: '10.00', reference: 'NONE-0' });
  const third = db.prepare('SELECT id, bonus_bp FROM topup_requests ORDER BY id DESC LIMIT 1').get();
  assert.equal(third.bonus_bp, 0);
  await a.submit('/admin/payments', `/admin/topups/${third.id}/approve`, {});
  assert.equal(bal('change@gmail.com'), 1050 + 1100 + 1000);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wallet_log WHERE kind = 'bonus'").get().n, 2);
  const act = (await a.req('/admin/activity')).html;
  assert.match(act, /Changed the top-up bonus: 10%/); assert.match(act, /Changed the top-up bonus: off/);
});

test('bonus amounts are rounded to the cent, and a bonus that rounds to nothing is not recorded', async () => {
  fresh();
  const a = await admin();
  await a.submit('/admin/promotions', null, { enabled: '1', pct: '2.5' });
  const b = await customer('Round', 'round@gmail.com');
  await topup(b, { amount: '1.00', reference: 'ONE-1' });     // 2.5 cents -> 3
  await topup(b, { amount: '7.77', reference: 'ODD-2' });     // 19.425 cents -> 19
  const [r1, r2] = db.prepare('SELECT id FROM topup_requests ORDER BY id').all();
  await a.submit('/admin/payments', `/admin/topups/${r1.id}/approve`, {});
  await a.submit('/admin/payments', `/admin/topups/${r2.id}/approve`, {});
  assert.equal(bal('round@gmail.com'), 100 + 3 + 777 + 19);
  await a.submit('/admin/promotions', null, { enabled: '1', pct: '0.01' });  // 1.00 * 0.01% = 0.01 cent -> nothing
  await topup(b, { amount: '1.00', reference: 'TINY-3' });
  await a.submit('/admin/payments', `/admin/topups/${db.prepare('SELECT MAX(id) AS id FROM topup_requests').get().id}/approve`, {});
  assert.equal(bal('round@gmail.com'), 100 + 3 + 777 + 19 + 100);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wallet_log WHERE kind = 'bonus'").get().n, 2);
});

test('the balance limit counts the bonus; an approval that would go over changes nothing, bonus included', async () => {
  fresh();
  const a = await admin();
  const b = await customer('Cap', 'cap@gmail.com');
  setBal('cap@gmail.com', 990000); // $9,900
  const bad = await topup(b, { amount: '97.00' });   // 97 fits on its own, but with the 4.85 bonus it would pass $10,000
  assert.equal(bad.status, 400); assert.match(bad.html, /over \$10000\.00/);
  assert.equal((await topup(b, { amount: '90.00' })).status, 302); // 90 + 4.50 fits
  setBal('cap@gmail.com', 990800);                    // the balance grew meanwhile: the 90 still fits, the bonus no longer does
  const id = db.prepare('SELECT id FROM topup_requests').get().id;
  await a.submit('/admin/payments', `/admin/topups/${id}/approve`, {});
  assert.equal(bal('cap@gmail.com'), 990800);
  assert.equal(db.prepare('SELECT status FROM topup_requests').get().status, 'pending');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wallet_log').get().n, 0);
});

test('rejected and cancelled requests give no bonus', async () => {
  fresh();
  const a = await admin();
  const b = await customer('NoB', 'nob@gmail.com');
  await topup(b, { amount: '10.00', reference: 'R-1' }); await topup(b, { amount: '10.00', reference: 'C-1' });
  const [r, c] = db.prepare('SELECT id FROM topup_requests ORDER BY id').all();
  await a.submit('/admin/payments', `/admin/topups/${r.id}/reject`, { note: 'no' });
  await b.submit('/wallet', `/wallet/requests/${c.id}/cancel`, {});
  assert.equal(bal('nob@gmail.com'), 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wallet_log").get().n, 0);
  assert.doesNotMatch((await b.req('/wallet')).html, /\+\$0\.50 bonus/);
});

test('the Promotions page: admins only, validated, in More, with a live example, and in Khmer', async () => {
  fresh();
  const a = await admin();
  const page = (await a.req('/admin/promotions')).html;
  assert.match(page, /<h1>Promotions &amp; Coupons<\/h1>/); assert.match(page, /<p class="back-row"><a class="btn ghost small" href="\/admin\/more">← More<\/a><\/p>/);
  assert.match(page, /name="enabled" value="1" checked/); assert.match(page, /name="pct"[^>]*value="5"/);
  assert.match(page, /There is no end date/); assert.match(page, /New coupon/);
  assert.match((await a.req('/admin/more')).html, /<li><a href="\/admin\/promotions"><span>Promotions &amp; Coupons<\/span>/);
  for (const bad of ['0', '51', 'abc', '-1', '5%', '']) {
    const r = await a.submit('/admin/promotions', null, { enabled: '1', pct: bad });
    assert.equal(r.status, 400, bad); assert.match(r.html, /percentage above 0 and up to 50/);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'promo.%'").get().n, 0); // nothing saved on errors
  const ok = await a.submit('/admin/promotions', null, { enabled: '1', pct: '7,5' });
  assert.equal(ok.location, '/admin/promotions');
  assert.match((await a.req('/admin/promotions')).html, /name="pct"[^>]*value="7\.5"/);
  const c = await customer();
  assert.equal((await c.req('/admin/promotions')).status, 403);
  assert.equal((await browser().req('/admin/promotions')).location, '/login');
  assert.equal((await c.submit('/wallet', '/admin/promotions', { enabled: '1', pct: '50' })).status, 403);
  assert.equal(Number(db.prepare("SELECT value FROM settings WHERE key = 'promo.topup_bonus_pct'").get().value), 7.5);
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /data-promo-example/);
  const k = await admin('km');
  assert.match((await k.req('/admin/promotions')).html, /ប៉ូនុសបញ្ចូលលុយ \(អចិន្ត្រៃយ៍\)/);
  const kc = browser('km');
  await kc.submit('/register', null, { name: 'Kh', email: 'khbonus@gmail.com', password: pw, confirm: pw });
  assert.match((await kc.req('/wallet')).html, /ប្រូម៉ូសិនអចិន្ត្រៃយ៍/);
});
