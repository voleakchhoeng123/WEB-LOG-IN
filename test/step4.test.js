// Product photos, coupon codes, the order search / pages / CSV download, and the daily Telegram summary.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const pw = 'correct-horse-9';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
let fake, sent, server, base, db, notifier;

before(async () => {
  sent = [];
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { sent.push(JSON.parse(body || '{}').text); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, result: {} })); });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, payments: { aba: 'ABA 000 111 222' },
    telegram: { token: '123:token', chatId: '-100', apiBase: `http://127.0.0.1:${fake.address().port}` } });
  ({ notifier } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
});
after(() => { notifier.stop(); server.close(); fake.close(); });
beforeEach(async () => {
  await notifier.idle(); sent.length = 0;
  db.exec(`DELETE FROM telegram_queue; DELETE FROM stock_alerts; DELETE FROM activity_log; DELETE FROM wallet_log; DELETE FROM topup_requests; DELETE FROM notices;
    DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM product_photos; DELETE FROM products; DELETE FROM coupons;
    DELETE FROM sessions; DELETE FROM users WHERE is_admin = 0 OR staff_role IS NOT NULL; DELETE FROM settings;`);
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('orders.expire_enabled', '0', 1)").run(); // sample orders are old: keep them
});

function browser(lang = 'en') {
  const jar = new Map([['lang', lang]]);
  async function req(p, { method = 'GET', form, multipart } = {}) {
    let body; const headers = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (form) { body = new URLSearchParams(form); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    if (multipart) {
      body = new FormData();
      for (const [k, v] of Object.entries(multipart)) body.append(k, v instanceof Buffer ? new Blob([v]) : v, ...(v instanceof Buffer ? ['photo.png'] : []));
    }
    const res = await fetch(base + p, { method, redirect: 'manual', headers, body });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, location: res.headers.get('location'), type: res.headers.get('content-type'), disposition: res.headers.get('content-disposition'),
      cache: res.headers.get('cache-control'), buf, html: buf.toString('utf8') };
  }
  const csrfOf = async (p) => (await req(p)).html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const submit = async (getPath, postPath, fields) => req(postPath || getPath, { method: 'POST', form: { _csrf: await csrfOf(getPath), ...fields } });
  const upload = async (getPath, postPath, fields) => req(postPath, { method: 'POST', multipart: { _csrf: await csrfOf(getPath), ...fields } });
  return { req, submit, upload };
}
const admin = async () => { const b = browser(); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
let n = 0;
const buyer = async () => {
  const b = browser(); n += 1;
  await b.submit('/register', null, { name: `Buyer ${n}`, email: `buyer${n}@gmail.com`, password: pw, confirm: pw });
  b.email = `buyer${n}@gmail.com`;
  return b;
};
const product = (price = 1000, stock = 50, extra = {}) => Number(db.prepare(`INSERT INTO products (name, price_cents, stock, is_digital, product_type, created_at)
  VALUES (?, ?, ?, ?, ?, ?)`).run(extra.name || 'Netflix 1 month', price, stock, extra.physical ? 0 : 1, extra.physical ? null : 'subscription', Date.now()).lastInsertRowid);
const DETAILS = { name: 'Sok', phone: '096555111', contact: '@sok', province: 'Phnom Penh', address: 'Street 5, Daun Penh' };
async function checkout(b, id, fields = {}) {
  await b.submit('/shop', '/cart/add', { product_id: String(id), qty: String(fields.qty || 1) });
  return b.submit('/checkout', null, { ...DETAILS, payment: 'aba', ...fields });
}
const orderOf = (r) => db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(r.location.split('/')[2]));
const coupon = (code, kind, value, extra = {}) => db.prepare(`INSERT INTO coupons (code, kind, value, min_cents, max_uses, expires_at, active, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(code, kind, value, extra.min || 0, extra.max ?? null, extra.expires ?? null, extra.active ?? 1, Date.now());

// ---------------------------------------------------------------- product photos
test('an admin adds a product with a photo; everyone sees it, with a long cache', async () => {
  const a = await admin();
  const r = await a.upload('/admin/products/new', '/admin/products', { name: 'Spotify', price: '3', stock: '5', type: 'subscription', delivery: 'manual', active: '1', photo: PNG });
  assert.equal(r.status, 302);
  const p = db.prepare("SELECT * FROM products WHERE name = 'Spotify'").get();
  assert.ok(p.photo_at);
  const shop = await browser().req('/shop');
  assert.match(shop.html, new RegExp(`<img src="/photos/${p.id}\\?v=${p.photo_at}"`));
  const img = await browser().req(`/photos/${p.id}?v=${p.photo_at}`);
  assert.equal(img.status, 200);
  assert.equal(img.type, 'image/png');
  assert.match(img.cache, /immutable/);
  assert.deepEqual(img.buf, PNG);
});

test('a file that is not a picture is refused and nothing is saved; a photo can be changed and removed', async () => {
  const a = await admin();
  const bad = await a.upload('/admin/products/new', '/admin/products', { name: 'Fake', price: '3', stock: '5', active: '1', photo: Buffer.from('<?php echo 1; ?> not a picture') });
  assert.equal(bad.status, 400);
  assert.match(bad.html, /Please choose a picture/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Fake'").get().n, 0);

  const id = product();
  const edit = `/admin/products/${id}/edit`;
  await a.upload(edit, `/admin/products/${id}`, { name: 'Netflix 1 month', price: '10', active: '1', photo: PNG });
  const first = db.prepare('SELECT photo_at FROM products WHERE id = ?').get(id).photo_at;
  assert.ok(first);
  assert.match((await a.req(edit)).html, /Remove this photo/);
  // saving without a new picture keeps the photo
  await a.upload(edit, `/admin/products/${id}`, { name: 'Netflix 1 month', price: '10', active: '1' });
  assert.equal(db.prepare('SELECT photo_at FROM products WHERE id = ?').get(id).photo_at, first);
  // removing it
  await a.upload(edit, `/admin/products/${id}`, { name: 'Netflix 1 month', price: '10', active: '1', remove_photo: '1' });
  assert.equal(db.prepare('SELECT photo_at FROM products WHERE id = ?').get(id).photo_at, null);
  assert.equal((await browser().req(`/photos/${id}`)).status, 404);
});

test('customers cannot upload product photos', async () => {
  const id = product();
  const b = await buyer();
  const r = await b.upload('/shop', `/admin/products/${id}`, { name: 'Hacked', price: '0.01', photo: PNG });
  assert.notEqual(r.status, 302);
  assert.equal(db.prepare('SELECT name, photo_at FROM products WHERE id = ?').get(id).name, 'Netflix 1 month');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM product_photos').get().n, 0);
});

// ---------------------------------------------------------------- coupons
test('the admin creates a coupon on Promotions; bad values are explained', async () => {
  const a = await admin();
  const bad = await a.submit('/admin/promotions', '/admin/promotions/coupons', { code: 'x', kind: 'percent', value: '95', min: 'abc', max_uses: '0', expires: '2020-01-01' });
  assert.equal(bad.status, 400);
  for (const re of [/3 to 20 letters/, /1 to 90/, /minimum order/, /number of uses/, /today or later/]) assert.match(bad.html, re);
  const ok = await a.submit('/admin/promotions', '/admin/promotions/coupons', { code: ' new year10 ', kind: 'percent', value: '10', min: '', max_uses: '', expires: '' });
  assert.equal(ok.status, 302);
  const c = db.prepare('SELECT * FROM coupons').get();
  assert.equal(c.code, 'NEWYEAR10'); assert.equal(c.kind, 'percent'); assert.equal(c.value, 10);
  const page = (await a.req('/admin/promotions')).html;
  assert.match(page, /NEWYEAR10/); assert.match(page, /10% off/);
  const dup = await a.submit('/admin/promotions', '/admin/promotions/coupons', { code: 'newyear10', kind: 'amount', value: '2' });
  assert.match(dup.html, /already exists/);
  assert.match((await a.req('/admin/activity')).html, /Created the coupon NEWYEAR10/);
});

test('a customer applies a coupon at checkout and the order is cheaper; the fee follows the lower total', async () => {
  const id = product(1000); coupon('SAVE10', 'percent', 10);
  const b = await buyer();
  await b.submit('/shop', '/cart/add', { product_id: String(id), qty: '2' });
  const applied = await b.submit('/checkout', null, { ...DETAILS, payment: 'aba', coupon: 'save10', step: 'apply' });
  assert.equal(applied.status, 200);
  assert.match(applied.html, /Coupon SAVE10 applied: \$2\.00 off/);
  assert.match(applied.html, /value="SAVE10"/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0); // applying never orders
  const r = await b.submit('/checkout', null, { ...DETAILS, payment: 'aba', coupon: 'SAVE10' });
  const o = orderOf(r);
  assert.equal(o.subtotal_cents, 2000); assert.equal(o.discount_cents, 200); assert.equal(o.total_cents, 1800); assert.equal(o.coupon_code, 'SAVE10');
  const page = (await b.req(`/orders/${o.id}`)).html;
  assert.match(page, /Coupon SAVE10/); assert.match(page, /−\$2\.00/);
});

test('coupon rules: wrong, off, expired, minimum, once per customer, used up, and cancelling gives the use back', async () => {
  const id = product(500, 99);
  coupon('OFFNOW', 'amount', 100, { active: 0 }); coupon('OLD', 'amount', 100, { expires: Date.now() - 1000 });
  coupon('BIG', 'amount', 100, { min: 2000 }); coupon('ONE', 'amount', 100, { max: 1 });
  const b = await buyer();
  await b.submit('/shop', '/cart/add', { product_id: String(id), qty: '1' });
  const tryCode = (code) => b.submit('/checkout', null, { ...DETAILS, payment: 'aba', coupon: code });
  assert.match((await tryCode('NOPE')).html, /not valid/);
  assert.match((await tryCode('OFFNOW')).html, /not valid/);
  assert.match((await tryCode('OLD')).html, /expired/);
  assert.match((await tryCode('BIG')).html, /at least \$20\.00/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0); // a bad code stops the order: the customer decides

  const first = orderOf(await tryCode('ONE'));
  assert.equal(first.total_cents, 400);
  // same customer again: refused. Another customer: used up (limit 1).
  await b.submit('/shop', '/cart/add', { product_id: String(id), qty: '1' });
  assert.match((await tryCode('ONE')).html, /already used/);
  const other = await buyer();
  await other.submit('/shop', '/cart/add', { product_id: String(id), qty: '1' });
  assert.match((await other.submit('/checkout', null, { ...DETAILS, payment: 'aba', coupon: 'ONE' })).html, /used up/);
  // the first customer cancels: the use comes back
  await b.submit(`/orders/${first.id}`, `/orders/${first.id}/cancel`, {});
  assert.equal(orderOf(await other.submit('/checkout', null, { ...DETAILS, payment: 'aba', coupon: 'ONE' })).discount_cents, 100);
});

test('a percent coupon worth nothing on a tiny order is refused, not shown as $0.00 off', async () => {
  const id = product(2); coupon('TEN', 'percent', 10);
  const b = await buyer();
  await b.submit('/shop', '/cart/add', { product_id: String(id), qty: '2' });
  const r = await b.submit('/checkout', null, { ...DETAILS, payment: 'aba', coupon: 'TEN', step: 'apply' });
  assert.equal(r.status, 400);
  assert.match(r.html, /too small for this coupon/);
  assert.doesNotMatch(r.html, /\$0\.00 off/);
});

test('an amount coupon never makes an order free, and never touches delivery', async () => {
  const id = product(300, 10, { physical: true, name: 'T-shirt' }); coupon('FIVE', 'amount', 500);
  const b = await buyer();
  const o = orderOf(await checkout(b, id, { coupon: 'FIVE' }));
  assert.equal(o.discount_cents, 299);
  assert.equal(o.total_cents, 1 + o.delivery_cents);
  assert.ok(o.delivery_cents > 0);
});

test('paying from the balance with a coupon: the confirm page shows the discount and takes the lower total', async () => {
  const id = product(1000); coupon('HALF', 'percent', 50);
  const b = await buyer();
  db.prepare('UPDATE users SET balance_cents = 600 WHERE email = ?').run(b.email);
  await b.submit('/shop', '/cart/add', { product_id: String(id), qty: '1' });
  const review = await b.submit('/checkout', null, { ...DETAILS, payment: 'wallet', coupon: 'HALF' });
  assert.equal(review.status, 200);
  assert.match(review.html, /Confirm and pay \$5\.00/);
  assert.match(review.html, /name="coupon" value="HALF"/);
  const expect = review.html.match(/name="expect" value="(\d+)"/)[1];
  const done = await b.submit('/checkout', null, { ...DETAILS, payment: 'wallet', coupon: 'HALF', step: 'confirm', expect });
  const o = orderOf(done);
  assert.equal(o.status, 'paid'); assert.equal(o.total_cents, 500);
  assert.equal(db.prepare('SELECT balance_cents FROM users WHERE email = ?').get(b.email).balance_cents, 100);
});

test('a used coupon can only be turned off; an unused one can be deleted; a turned-off code stops working', async () => {
  const id = product(); coupon('USED', 'amount', 100); coupon('FRESH', 'amount', 100);
  const b = await buyer();
  orderOf(await checkout(b, id, { coupon: 'USED' }));
  const a = await admin();
  const ids = Object.fromEntries(db.prepare('SELECT code, id FROM coupons').all().map((c) => [c.code, c.id]));
  const del = await a.submit('/admin/promotions', `/admin/promotions/coupons/${ids.USED}/delete`, {});
  assert.equal(del.status, 302);
  assert.ok(db.prepare("SELECT 1 FROM coupons WHERE code = 'USED'").get());
  await a.submit('/admin/promotions', `/admin/promotions/coupons/${ids.FRESH}/delete`, {});
  assert.equal(db.prepare("SELECT 1 FROM coupons WHERE code = 'FRESH'").get(), undefined);
  await a.submit('/admin/promotions', `/admin/promotions/coupons/${ids.USED}/off`, {});
  const c2 = await buyer();
  await c2.submit('/shop', '/cart/add', { product_id: String(id), qty: '1' });
  assert.match((await c2.submit('/checkout', null, { ...DETAILS, payment: 'aba', coupon: 'USED' })).html, /not valid/);
});

// ---------------------------------------------------------------- order search, pages, CSV
function manyOrders(count) {
  const uid = Number(db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('many@gmail.com', 'Many', 'x', 1)").run().lastInsertRowid);
  const ins = db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate, ship_name, ship_phone, ship_province,
    ship_address, is_digital, contact, created_at) VALUES (?, ?, 'aba', 100, 0, 100, 4100, ?, ?, '', '', 1, ?, ?)`);
  for (let i = 1; i <= count; i++) ins.run(uid, i % 2 ? 'pending' : 'paid', i === 7 ? 'Dara Chan' : `Person ${i}`, i === 7 ? '012777888' : '010000000', i === 9 ? '=HYPERLINK("x")' : '@c', Date.UTC(2026, 10, 1 + (i % 28), 5));
  return uid;
}

test('admin orders: search by order number, name, phone or email; status and dates; 50 a page', async () => {
  manyOrders(120);
  const a = await admin();
  const first = (await a.req('/admin/orders')).html;
  assert.match(first, /Showing 1–50 of 120 orders/);
  assert.match(first, /Page 1 of 3/);
  assert.match((await a.req('/admin/orders?page=3')).html, /Showing 101–120 of 120 orders/);
  const id7 = db.prepare("SELECT id FROM orders WHERE ship_name = 'Dara Chan'").get().id;
  for (const q of [`#${String(id7).padStart(5, '0')}`, String(id7), 'dara', '012 777 888', '+855 12 777 888']) {
    const html = (await a.req(`/admin/orders?q=${encodeURIComponent(q)}`)).html;
    assert.match(html, /Dara Chan/, q);
    if (!/^\d+$/.test(q)) assert.match(html, /of 1 orders/, q); // a bare number also finds names and contacts containing it
  }
  assert.match((await a.req('/admin/orders?q=many%40gmail')).html, /of 120 orders/);
  assert.match((await a.req('/admin/orders?status=paid')).html, /of 60 orders/);
  assert.match((await a.req('/admin/orders?status=paid&q=dara')).html, /No orders match your search/); // order 7 is pending
  const day = (await a.req('/admin/orders?from=2026-11-02&to=2026-11-02')).html; // i % 28 === 1: orders 1, 29, 57, 85, 113
  assert.match(day, /of 5 orders/);
  // page links keep the filters
  assert.match((await a.req('/admin/orders?status=pending')).html, /href="\/admin\/orders\?status=pending&amp;page=2"/);
});

test('admin orders download as CSV: same filters, Khmer-safe, formulas made harmless, logged', async () => {
  manyOrders(12);
  const a = await admin();
  const csv = await a.req('/admin/orders/export.csv?status=pending');
  assert.equal(csv.status, 200);
  assert.match(csv.type, /text\/csv; charset=utf-8/);
  assert.match(csv.disposition, /attachment; filename="orders-\d{4}-\d{2}-\d{2}-pending\.csv"/);
  assert.deepEqual([...csv.buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // BOM, so Excel reads Khmer correctly
  const rows = csv.html.slice(1).trim().split('\r\n');
  assert.match(rows[0], /^Order,Date \(Cambodia\),Status,Customer,Email,Phone/);
  assert.equal(rows.length, 1 + 6);
  assert.ok(rows.slice(1).every((r) => /,pending,/.test(r)));
  assert.match(csv.html, /"'=HYPERLINK\(""x""\)"/);
  assert.match((await a.req('/admin/activity')).html, /Downloaded 6 orders as a spreadsheet/);
  assert.equal((await browser().req('/admin/orders/export.csv')).status, 302); // guests go to log in
});

// ---------------------------------------------------------------- daily summary
test('the daily summary goes out once a day after the chosen hour, with counts only', async () => {
  const id = product(1000);
  const b = await buyer();
  const o = orderOf(await checkout(b, id));
  db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(o.id);
  await notifier.idle(); sent.length = 0;
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('notify.daily_hour', '21', 1) ON CONFLICT(key) DO UPDATE SET value = '21'").run();
  const kh = (h) => { const d = new Date(Date.now() + 7 * 3600 * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h) - 7 * 3600 * 1000; };
  assert.equal(await notifier.dailyTick(kh(20)), false); // before 9 PM: nothing
  assert.equal(sent.length, 0);
  const { text } = notifier.summaryText(kh(21));
  assert.match(text, /DAILY SUMMARY/);
  assert.doesNotMatch(text, /Buyer|gmail|096555111/); // no customer details
  if (o.created_at >= kh(0)) { assert.match(text, /Orders placed: <b>1<\/b>/); assert.match(text, /Paid orders: <b>1 · 10\.00 USD<\/b>/); }
  assert.equal(await notifier.dailyTick(kh(21)), true);
  assert.equal(await notifier.dailyTick(kh(22)), false); // already sent today
  assert.equal(sent.filter((x) => /DAILY SUMMARY/.test(x)).length, 1);
  // switched off: nothing
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('notify.daily', '0', 1)").run();
  db.prepare("DELETE FROM settings WHERE key = 'notify.daily_last'").run();
  assert.equal(await notifier.dailyTick(kh(23)), false);
});

test('the Notifications page saves the daily summary hour and can send it now', async () => {
  const a = await admin();
  const page = (await a.req('/admin/notifications')).html;
  assert.match(page, /Daily summary/); assert.match(page, /<option value="21" selected>9:00 PM/);
  await a.submit('/admin/notifications', null, { threshold: '5', enabled: '1', daily: '1', daily_hour: '8' });
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'notify.daily_hour'").get().value, '8');
  const bad = await a.submit('/admin/notifications', null, { threshold: '5', daily: '1', daily_hour: '99' });
  assert.equal(bad.status, 400);
  sent.length = 0;
  const r = await a.submit('/admin/notifications', '/admin/notifications/summary', {});
  assert.equal(r.status, 302);
  assert.equal(sent.filter((x) => /DAILY SUMMARY/.test(x)).length, 1);
});

test('the new pages are in Khmer', async () => {
  const a = await admin();
  await a.req('/lang/km');
  assert.match((await a.req('/admin/orders')).html, /ស្វែងរក/);
  assert.match((await a.req('/admin/promotions')).html, /គូប៉ុងថ្មី/);
  assert.match((await a.req('/admin/notifications')).html, /របាយការណ៍ប្រចាំថ្ងៃ/);
});
