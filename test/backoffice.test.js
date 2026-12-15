// Refunds, Reports & Analytics, the customer chat button (Telegram) and installing the shop as an app.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const { monthStart } = require('../src/backoffice');
const staff = require('../src/staff');

const pw = 'correct-horse-9';
let server, base, db, notifier;

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, khrRate: 4100 });
  ({ notifier } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  const hash = bcrypt.hashSync(pw, 4);
  const add = db.prepare('INSERT INTO users (email, name, password_hash, created_at, is_admin, staff_role, permissions) VALUES (?, ?, ?, ?, ?, ?, ?)');
  add.run('boss@shop.com', 'Boss', hash, 1, 1, null, null);
  add.run('stock@shop.com', 'Ina', hash, 1, 1, 'inventory', staff.ROLES.inventory.perms.join(','));
  add.run('c@shop.com', 'Dara', hash, Date.now(), 0, null, null);
});
after(() => { notifier.stop(); server.close(); });
beforeEach(() => {
  db.exec(`DELETE FROM activity_log; DELETE FROM wallet_log; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM sessions;
    DELETE FROM settings WHERE key = 'shop.chat';`);
});

function browser() {
  const jar = new Map([['lang', 'en']]);
  async function req(p, { method = 'GET', form } = {}) {
    const res = await fetch(base + p, { method, redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form ? new URLSearchParams(form) : undefined });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return { status: res.status, location: res.headers.get('location'), type: res.headers.get('content-type'), html: await res.text() };
  }
  const submit = async (getPath, postPath, fields) => {
    const page = await req(getPath);
    return req(postPath || getPath, { method: 'POST', form: { _csrf: page.html.match(/name="_csrf" value="([^"]+)"/)?.[1], ...fields } });
  };
  return { req, submit };
}
const as = async (email) => { const b = browser(); await b.submit('/login', null, { email, password: pw }); return b; };
const userId = (email) => db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;

// An order: `paid` = it had been paid; `refund` = cents given back to the balance.
function order({ status = 'paid', total = 1000, cost = 600, paidAt = Date.now(), refund = null, method = 'khqr', at = Date.now(), fee = 0, discount = 0 } = {}) {
  const id = Number(db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate, ship_name, ship_phone, ship_province, ship_address,
    fee_cents, discount_cents, refund_cents, created_at, paid_at) VALUES (?, ?, ?, ?, 0, ?, 4100, 'Dara', '012', '', '', ?, ?, ?, ?, ?)`)
    .run(userId('c@shop.com'), status, method, total + discount, total, fee, discount, refund, at, paidAt).lastInsertRowid);
  db.prepare("INSERT INTO order_items (order_id, product_id, name, unit_price_cents, cost_cents, qty) VALUES (?, NULL, 'Gift card', ?, ?, 1)").run(id, total + discount, cost);
  return id;
}

test('More has no "coming soon" left: Refunds, Customer chat and Reports open', async () => {
  const b = await as('boss@shop.com');
  const more = (await b.req('/admin/more')).html;
  assert.doesNotMatch(more, /class="soon"/);
  for (const href of ['/admin/refunds', '/admin/support', '/admin/reports', '/admin/customers']) {
    assert.match(more, new RegExp(`href="${href}"`), href);
    const page = await b.req(href);
    assert.equal(page.status, 200, href);
    assert.match(page.html, /href="\/admin\/more"[^>]*>[^<]*← More/, `${href} has a back button`);
  }
  // A staff member only gets what their role allows: Inventory has the Dashboard, so Reports, but not money or messages.
  const s = await as('stock@shop.com');
  assert.equal((await s.req('/admin/reports')).status, 200);
  assert.equal((await s.req('/admin/reports.csv')).status, 200);
  assert.equal((await s.req('/admin/refunds')).status, 403);
  assert.equal((await s.req('/admin/support')).status, 403);
  // Customers cannot open them at all.
  const c = await as('c@shop.com');
  for (const href of ['/admin/refunds', '/admin/reports', '/admin/support']) assert.notEqual((await c.req(href)).status, 200, href);
});

test('Refunds lists paid orders that were cancelled, and what went back to the balance', async () => {
  const back = order({ status: 'cancelled', refund: 1000, total: 1000 });
  const other = order({ status: 'cancelled', refund: null, total: 450 });
  const unpaid = order({ status: 'cancelled', paidAt: null, total: 300 });
  const live = order({ status: 'paid', total: 700 });
  const b = await as('boss@shop.com');
  const html = (await b.req('/admin/refunds')).html;
  assert.match(html, new RegExp(`href="/orders/${back}"`)); assert.match(html, new RegExp(`href="/orders/${other}"`));
  assert.doesNotMatch(html, new RegExp(`href="/orders/${unpaid}"`)); assert.doesNotMatch(html, new RegExp(`href="/orders/${live}"`));
  assert.match(html, /<strong class="ok-text">\$10\.00<\/strong><div class="muted-sm">to their balance/);
  assert.match(html, /Not through the balance/);
  assert.match(html, /<span class="stat-n">\$10\.00<\/span><span class="stat-l">Given back this month<\/span><span class="stat-s">1 order/);
  assert.match(html, /How to give a refund/);
  db.exec('DELETE FROM order_items; DELETE FROM orders;');
  assert.match((await b.req('/admin/refunds')).html, /No refunds yet/);
});

test('Reports shows 12 months with net profit, refunds and new customers, and downloads as CSV', async () => {
  const now = Date.now();
  order({ total: 1000, cost: 600, fee: 50, discount: 100 }); // this month: 11.00 sold for, 10.00 paid; profit 11 - 6 - 0.5 - 1 = 3.50
  order({ total: 2000, cost: null, at: monthStart(now, 2) + 3600000 }); // two months ago, no cost set
  order({ total: 900, at: monthStart(now, 13) }); // older than a year: not counted
  order({ status: 'cancelled', refund: 400, total: 400 });
  const b = await as('boss@shop.com');
  const html = (await b.req('/admin/reports')).html;
  const rows = [...html.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g)][0][1].match(/<tr/g);
  assert.equal(rows.length, 12);
  assert.match(html, /<span class="stat-n">\$30\.00<\/span><span class="stat-l">Sales<\/span><span class="stat-s">2 paid orders/);
  assert.match(html, /<span class="stat-n"><span class="">\$23\.50<\/span><\/span><span class="stat-l">Net profit/); // 3.50 + 20.00 (no cost counts as 0)
  assert.match(html, /<span class="stat-n">\$4\.00<\/span><span class="stat-l">Refunds/);
  assert.match(html, /<span class="stat-n">1<\/span><span class="stat-l">New customers/);
  assert.match(html, /No cost set/); assert.match(html, /Quick edit/);
  assert.match(html, /href="\/admin\/reports\.csv"/);
  const csv = await b.req('/admin/reports.csv');
  assert.match(csv.type, /text\/csv/);
  const lines = csv.html.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines.length, 14); // title + 12 months + total
  assert.equal(lines[0], 'Month,Paid orders,Sales USD,Discounts USD,Payment fees USD,Net profit USD,Refunds USD,New customers');
  assert.match(lines[1], /^\d{4}-\d{2},1,10\.00,1\.00,0\.50,3\.50,4\.00,1$/);
  assert.equal(lines[13], 'Total,2,30.00,1.00,0.50,23.50,4.00,1');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM activity_log WHERE action = 'reports.export'").get().n, 1);
});

test('the Telegram chat button: set by the admin, shown on shop pages to customers only', async () => {
  const b = await as('boss@shop.com');
  const guest = browser();
  assert.doesNotMatch((await guest.req('/')).html, /chat-fab/); // off until a username is set
  // Bad usernames are refused; links and @ are tidied.
  const bad = await b.submit('/admin/support', null, { username: 'ab' });
  assert.equal(bad.status, 400); assert.match(bad.html, /Please enter a Telegram username like @sellingkh/);
  const bad2 = await b.submit('/admin/support', null, { username: '"><script>x</script>' });
  assert.equal(bad2.status, 400); assert.doesNotMatch(bad2.html, /"><script>x/);
  const ok = await b.submit('/admin/support', null, { username: 'https://t.me/Selling_KH' });
  assert.equal(ok.status, 302);
  const saved = (await b.req('/admin/support')).html;
  assert.match(saved, /Customers now see the Telegram chat button/); assert.match(saved, /value="@Selling_KH"/);
  // Everyone shopping sees it, on every shop page; the admin's own pages do not.
  for (const p of ['/', '/shop', '/cart', '/login']) assert.match((await guest.req(p)).html, /<a class="chat-fab" href="https:\/\/t\.me\/Selling_KH" target="_blank" rel="noopener noreferrer"/, p);
  const c = await as('c@shop.com');
  assert.match((await c.req('/account')).html, /class="chat-fab"/);
  assert.doesNotMatch((await b.req('/admin/orders')).html, /class="chat-fab"/);
  assert.doesNotMatch((await b.req('/')).html, /class="chat-fab"/);
  assert.equal(db.prepare("SELECT detail FROM activity_log WHERE action = 'support.chat'").get().detail.includes('@Selling_KH'), true);
  // Empty turns it off again.
  await b.submit('/admin/support', null, { username: '' });
  assert.doesNotMatch((await guest.req('/')).html, /chat-fab/);
});

test('the shop can be added to a phone home screen like an app', async () => {
  const guest = browser();
  const html = (await guest.req('/')).html;
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html, /<meta name="theme-color"/);
  const m = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(m.status, 200); assert.match(m.headers.get('content-type'), /manifest\+json|json/);
  const man = await m.json();
  assert.equal(man.name, 'SELLING KH'); assert.equal(man.display, 'standalone'); assert.equal(man.start_url.startsWith('/'), true);
  for (const icon of man.icons) {
    const file = path.join(__dirname, '..', 'public', icon.src);
    assert.ok(fs.existsSync(file), icon.src);
    const buf = fs.readFileSync(file); // PNG width and height are at bytes 16–23
    assert.equal(`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`, icon.sizes, icon.src);
  }
  // The account page has the (hidden until the phone can install it) "Get the app" card.
  const c = await as('c@shop.com');
  assert.match((await c.req('/account')).html, /data-install-card hidden/);
});
