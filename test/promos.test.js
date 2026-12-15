// Flash sales, bundles, member levels and invite-a-friend rewards.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const { fromLocalInput } = require('../src/promosRoutes');

const pw = 'correct-horse-9';
let server, base, db;

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, khrRate: 4100 });
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
});
after(() => server.close());
beforeEach(() => {
  db.exec(`DELETE FROM bundle_items; DELETE FROM bundles; DELETE FROM wallet_log; DELETE FROM notices; DELETE FROM telegram_queue; DELETE FROM activity_log;
    DELETE FROM order_items; DELETE FROM orders; DELETE FROM stock_alerts; DELETE FROM stock_log; DELETE FROM products; DELETE FROM sessions;
    DELETE FROM users WHERE is_admin = 0; DELETE FROM settings WHERE key LIKE 'promo.%';`);
  // only the feature under test is on
  for (const [k, v] of [['promo.loyalty', '0'], ['promo.referral', '0'], ['promo.topup_bonus', '0']]) db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 1)').run(k, v);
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
const customer = async (email = 'dara@gmail.com', b = browser()) => {
  await b.submit('/register', null, { name: 'Sok Dara', email, password: pw, confirm: pw });
  const id = db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
  db.prepare('UPDATE users SET balance_cents = 10000 WHERE id = ?').run(id); // $100 to spend
  return { b, id };
};
const admin = async () => { const b = browser(); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const product = (name, price = 500, stock = 10) => Number(db.prepare(`INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, active, created_at)
  VALUES (?, ?, ?, 1, 'link', 'count', 1, 1)`).run(name, price, stock).lastInsertRowid);
// Pays the cart from the balance (form, then the review step) and returns the new order.
async function payFromBalance(b) {
  const form = { name: 'Sok Dara', phone: '012345678', contact: '@dara', payment: 'wallet' };
  const review = await b.submit('/checkout', '/checkout', form);
  const expect = review.html.match(/name="expect" value="(\d+)"/)?.[1];
  assert.ok(expect, 'review page shown');
  const done = await b.submit('/checkout', '/checkout', { ...form, step: 'confirm', expect });
  assert.match(done.location || '', /^\/orders\/\d+$/);
  return db.prepare('SELECT * FROM orders ORDER BY id DESC').get();
}

test('a flash sale lowers the price with a countdown, is charged at checkout, and ends by itself', async () => {
  const p = product('Netflix 1 month', 500);
  const a = await admin();
  const ends = new Date(Date.now() + 7 * 3600000 + 2 * 3600000).toISOString().slice(0, 16); // in two hours, Cambodia time
  let r = await a.submit('/admin/promotions', '/admin/promotions/sales', { product_id: String(p), sale_price: '5.00', ends });
  assert.equal(r.status, 400); assert.match(r.html, /lower than the normal price/);
  r = await a.submit('/admin/promotions', '/admin/promotions/sales', { product_id: String(p), sale_price: '3.99', ends });
  assert.equal(r.location, '/admin/promotions#flash');
  assert.ok(Math.abs(db.prepare('SELECT sale_ends_at FROM products WHERE id = ?').get(p).sale_ends_at - (Date.now() + 2 * 3600000)) < 120000);
  const { b } = await customer();
  const page = (await b.req(`/shop/${p}`)).html;
  assert.match(page, /\$3\.99/); assert.match(page, /<s class="was">\$5\.00<\/s>/); assert.match(page, /class="countdown" data-ends="\d+"/); assert.match(page, /−20%/);
  assert.match((await b.req('/shop')).html, /Flash sale/);
  await b.submit(`/shop/${p}`, '/cart/add', { product_id: String(p), qty: '2' });
  const o = await payFromBalance(b);
  assert.equal(o.total_cents, 798);
  assert.equal(db.prepare('SELECT unit_price_cents FROM order_items WHERE order_id = ?').get(o.id).unit_price_cents, 399);
  // when the time is up the normal price is back, with nothing to switch off
  db.prepare('UPDATE products SET sale_ends_at = ? WHERE id = ?').run(Date.now() - 1000, p);
  const later = (await b.req(`/shop/${p}`)).html;
  assert.doesNotMatch(later, /class="countdown"/); assert.match(later, /\$5\.00/);
  assert.match((await a.req('/admin/promotions')).html, /Ended/);
  assert.equal(fromLocalInput('2026-12-24T19:00'), Date.UTC(2026, 11, 24, 12, 0)); // 7 pm in Phnom Penh = 12:00 UTC
});

test('a bundle shows on its products, goes in the cart in one tap, and its saving is taken off at checkout', async () => {
  const n = product('Netflix', 450); const s = product('Spotify', 250);
  const a = await admin();
  let r = await a.submit('/admin/promotions', '/admin/promotions/bundles', { name: 'Netflix + Spotify', price: '7.00', item_0: String(n), item_1: String(s) });
  assert.equal(r.status, 400); assert.match(r.html, /lower than buying them one by one/);
  r = await a.submit('/admin/promotions', '/admin/promotions/bundles', { name: 'Netflix + Spotify', name_km: 'កញ្ចប់', price: '6.00', item_0: String(n), item_1: String(s) });
  assert.equal(r.location, '/admin/promotions#bundles');
  const id = db.prepare('SELECT id FROM bundles').get().id;
  const { b } = await customer();
  const page = (await b.req(`/shop/${n}`)).html;
  assert.match(page, /Buy together and save/); assert.match(page, /You save \$1\.00/);
  assert.match((await b.req('/')).html, /Bundle deals/);
  await b.submit(`/shop/${n}`, `/bundles/${id}/add`, {});
  const cart = (await b.req('/cart')).html;
  assert.match(cart, /Netflix \+ Spotify/); assert.match(cart, /−\$1\.00/); assert.match(cart, /<strong>\$6\.00<\/strong>/);
  const o = await payFromBalance(b);
  assert.equal(o.subtotal_cents, 700); assert.equal(o.bundle_cents, 100); assert.equal(o.total_cents, 600);
  assert.match((await b.req(`/orders/${o.id}`)).html, /Bundle deal/);
  // only one of the two in the cart: no saving
  await b.submit(`/shop/${n}`, '/cart/add', { product_id: String(n), qty: '1' });
  assert.doesNotMatch((await b.req('/cart')).html, /Netflix \+ Spotify/);
  // turned off: gone from the shop
  await a.submit('/admin/promotions', `/admin/promotions/bundles/${id}/off`, {});
  assert.doesNotMatch((await b.req(`/shop/${n}`)).html, /Buy together and save/);
});

test('member levels: paid spending unlocks a lasting discount, taken before the coupon', async () => {
  db.prepare("UPDATE settings SET value = '1' WHERE key = 'promo.loyalty'").run();
  const p = product('Gift card', 1000);
  const { b, id } = await customer();
  let acct = (await b.req('/account')).html;
  assert.match(acct, /Spend \$50\.00 more to become Silver and get 2% off/);
  // $60 already spent in paid orders: Silver (2%)
  db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate, ship_name, ship_phone, ship_province, ship_address, created_at)
    VALUES (?, 'paid', 'wallet', 6000, 0, 6000, 4100, 'x', 'x', '', '', 1)`).run(id);
  acct = (await b.req('/account')).html;
  assert.match(acct, /class="member-badge">⭐ Silver/); assert.match(acct, /Spend \$90\.00 more to become Gold/);
  await b.submit(`/shop/${p}`, '/cart/add', { product_id: String(p), qty: '2' });
  assert.match((await b.req('/cart')).html, /Silver member discount/);
  const o = await payFromBalance(b);
  assert.equal(o.loyalty_cents, 40); assert.equal(o.loyalty_level, 'Silver'); assert.equal(o.total_cents, 1960);
  // the admin changes the levels; bad input is refused
  const a = await admin();
  const bad = await a.submit('/admin/promotions', '/admin/promotions/members', { loyalty: '1', lv_name_0: 'Bronze', lv_min_0: '10', lv_pct_0: '50' });
  assert.equal(bad.status, 400); assert.match(bad.html, /up to 30%/);
  await a.submit('/admin/promotions', '/admin/promotions/members', { lv_name_0: 'Silver', lv_min_0: '50', lv_pct_0: '2' }); // box unticked: off
  await b.submit(`/shop/${p}`, '/cart/add', { product_id: String(p), qty: '1' });
  assert.doesNotMatch((await b.req('/cart')).html, /member discount/);
});

test('invite a friend: both get the reward once, after the friend\'s first paid order', async () => {
  db.prepare("UPDATE settings SET value = '1' WHERE key = 'promo.referral'").run();
  const p = product('Gift card', 300);
  const inviter = await customer('inviter@gmail.com');
  const acct = (await inviter.b.req('/account')).html;
  const link = acct.match(/value="http:\/\/[^"]+(\/r\/[A-Z2-9]{6})"/)?.[1];
  assert.ok(link, 'invite link on the account page');
  // the friend opens the link and signs up
  const fb = browser();
  const r = await fb.req(link);
  assert.equal(r.location, '/register');
  const friend = await customer('friend@gmail.com', fb);
  assert.equal(db.prepare('SELECT referred_by FROM users WHERE id = ?').get(friend.id).referred_by, inviter.id);
  // nothing yet: no paid order
  await fb.submit('/account', '/account', { name: 'Friend' });
  assert.equal(db.prepare('SELECT balance_cents FROM users WHERE id = ?').get(inviter.id).balance_cents, 10000);
  await fb.submit(`/shop/${p}`, '/cart/add', { product_id: String(p), qty: '1' });
  await payFromBalance(fb);
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(db.prepare('SELECT balance_cents FROM users WHERE id = ?').get(inviter.id).balance_cents, 10050);
  assert.equal(db.prepare('SELECT balance_cents FROM users WHERE id = ?').get(friend.id).balance_cents, 10000 - 300 + 50);
  assert.match((await inviter.b.req('/account')).html, /Your friend made their first order: \$0\.50/);
  // once only
  await fb.submit(`/shop/${p}`, '/cart/add', { product_id: String(p), qty: '1' });
  await payFromBalance(fb);
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(db.prepare('SELECT balance_cents FROM users WHERE id = ?').get(inviter.id).balance_cents, 10050);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wallet_log WHERE kind = 'referral'").get().n, 2);
  // a signed-in customer opening their own link changes nothing
  assert.equal((await inviter.b.req(link)).location, '/');
});
