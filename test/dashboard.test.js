// The Dashboard page: what the admin sees. (The numbers themselves are tested in dashboard-data.test.js.)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db;
const pw = 'correct-horse-9';
const HOUR = 36e5; const DAY = 24 * HOUR;

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('cust@shop.com', 'Cust', ?, 1, 0)").run(bcrypt.hashSync(pw, 4));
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
  return { req, submit };
}
const admin = async (lang) => { const b = browser(lang); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const page = async (query = '', lang) => (await (await admin(lang)).req(`/admin${query}`)).html;

const reset = () => db.exec('DELETE FROM stock_log; DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM categories');
const custId = () => db.prepare("SELECT id FROM users WHERE email = 'cust@shop.com'").get().id;
const product = (name, { stock = 10, active = 1, created = 1, cat = null, mode = 'manual', digital = 1, km = null } = {}) => Number(db.prepare(
  'INSERT INTO products (name, name_km, price_cents, stock, active, is_digital, delivery_mode, category_id, created_at) VALUES (?, ?, 100, ?, ?, ?, ?, ?, ?)')
  .run(name, km, stock, active, digital, mode, cat, created).lastInsertRowid);
function order({ status = 'paid', cents = 1000, at = Date.now(), method = 'aba', lines = [], digital = 1, info = '', gid = '', paidAt = null, province = '', name = 'Dara' } = {}) {
  const id = Number(db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate,
    ship_name, ship_phone, ship_province, ship_address, is_digital, contact, account_info, delivery_info, paid_at, created_at)
    VALUES (?, ?, ?, ?, 0, ?, 4100, ?, '012345678', ?, '', ?, '@dara', ?, ?, ?, ?)`)
    .run(custId(), status, method, cents, cents, name, province, digital, gid, info, paidAt, at).lastInsertRowid);
  for (const [pid, qty, unit] of lines) {
    // like a real checkout, the order line keeps a copy of the product's names
    db.prepare('INSERT INTO order_items (order_id, product_id, name, name_km, unit_price_cents, qty) VALUES (?, ?, (SELECT name FROM products WHERE id = ?), (SELECT name_km FROM products WHERE id = ?), ?, ?)').run(id, pid, pid, pid, unit ?? 100, qty);
  }
  return id;
}
// The <section class="card"> that has this heading
const card = (html, title) => {
  const i = html.indexOf(`<h2>${title}</h2>`);
  assert.ok(i >= 0, `card "${title}" not found`);
  const start = html.lastIndexOf('<section', i);
  return html.slice(start, html.indexOf('</section>', i));
};
const bars = (html) => (html.match(/class="bar-col"/g) || []).length;

test('an empty shop: every section is there and says so calmly', async () => {
  reset();
  const html = await page();
  assert.match(html, /<span class="stat-n">\$0\.00<\/span><span class="stat-l">Sales<\/span>/);
  assert.match(html, /<span class="stat-n">0<\/span><span class="stat-l">Orders<\/span>/);
  assert.match(html, /<span class="stat-n">\$0\.00<\/span><span class="stat-l">Average order<\/span>/);
  assert.match(html, /<span class="stat-n">0<\/span><span class="stat-l">Buyers<\/span>/);
  assert.equal((html.match(/<span class="stat-d flat">— no change<\/span>/g) || []).length, 4); // sales, orders, average, net profit
  assert.match(card(html, 'To send or ship'), /Nothing is waiting to be sent\./);
  assert.match(card(html, 'Waiting for payment'), /No unpaid orders\./);
  assert.match(card(html, 'Running low'), /Nothing is running low\./);
  assert.equal((html.match(/<span class="count-pill">0<\/span>/g) || []).length, 4); // not highlighted when there is nothing to do
  assert.match(card(html, 'Sales by payment method'), /No sales in this period\./);
  assert.match(card(html, 'Best sellers'), /No sales in this period\.[\s\S]*Everything on sale has sold in the last 30 days\./);
  assert.match(card(html, 'Sales by category'), /No sales in this period\./);
  assert.match(html, /No orders yet\./);
  assert.match(html, /No stock changes yet\./);
  assert.match(html, /No products yet\./);
  assert.equal(bars(html), 7);
  assert.doesNotMatch(html, /NaN|undefined|Infinity/);
});

test('sections come in a useful order: key numbers, what needs doing, trends, rankings, activity, stock', async () => {
  reset(); product('Order Check', { stock: 3 });
  const html = await page();
  const order = ['class="filters"', 'class="stats six"', '<h2>Needs attention</h2>', '<h2>To send or ship</h2>', '<h2>Waiting for payment</h2>', '<h2>Running low</h2>',
    '<h2>Sales over time</h2>', '<h2>Sales by payment method</h2>', '<h2>Best sellers</h2>', '<h2>Sales by category</h2>',
    '<h2>Recent orders</h2>', '<h2>Recent stock changes</h2>', 'id="stock-overview"'];
  const at = order.map((n) => html.indexOf(n));
  assert.ok(at.every((p) => p >= 0), `missing: ${order.filter((_, i) => at[i] < 0)}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'sections are out of order');
});

test('period picker: four choices, the current one marked, each with a working link', async () => {
  reset();
  const html = await page();
  const chips = [...html.matchAll(/<a class="chip( on)?" href="([^"]+)"( aria-current="true")?>([^<]+)<\/a>/g)].map((m) => [m[4], m[2], !!m[1]]);
  assert.deepEqual(chips, [['Today', '/admin?range=today', false], ['Last 7 days', '/admin', true], ['Last 30 days', '/admin?range=30d', false], ['This month', '/admin?range=month', false]]);
  const a = await admin();
  for (const [range, n] of Object.entries({ today: 24, '7d': 7, '30d': 30 })) {
    const h = (await a.req(`/admin?range=${range}`)).html;
    assert.equal(bars(h), n, range);
    assert.match(h, new RegExp(`<a class="chip on" href="${range === '7d' ? '/admin' : `/admin\\?range=${range}`}" aria-current="true">`), range);
  }
  const month = (await a.req('/admin?range=month')).html;
  assert.ok(bars(month) >= 1 && bars(month) <= 31);
  assert.match(month, /<a class="chip on" href="\/admin\?range=month"/);
  for (const bad of ['year', '', "7d'%20OR%201%3D1", '../x', 'TODAY']) {
    assert.equal(bars((await a.req(`/admin?range=${bad}`)).html), 7, `range=${bad} falls back to 7 days`);
  }
});

test('key numbers show the change against the period before', async () => {
  reset();
  const now = Date.now();
  order({ cents: 3000, at: now - HOUR });                       // this week: $30, 1 order
  order({ cents: 1000, at: now - 8 * DAY });                    // the week before: $10, 1 order
  order({ status: 'cancelled', cents: 500, at: now - HOUR });
  const html = await page();
  assert.match(html, /<span class="stat-n">\$30\.00<\/span><span class="stat-l">Sales<\/span>\s*<span class="stat-s">≈ 123,000៛<\/span><span class="stat-d up">▲ 200%<\/span>/);
  assert.match(html, /<span class="stat-n">1<\/span><span class="stat-l">Orders<\/span>\s*<span class="stat-s">1 cancelled<\/span><span class="stat-d flat">— no change<\/span>/);
  assert.match(html, /<span class="stat-n">\$30\.00<\/span><span class="stat-l">Average order<\/span>[\s\S]*?<span class="stat-d up">▲ 200%<\/span>/);
  assert.match(html, /All time: \$40\.00 from 2 orders/);
});

test('nothing before shows "new"; a drop shows a red down arrow', async () => {
  reset();
  const now = Date.now();
  order({ cents: 4000, at: now - HOUR });
  assert.match(await page(), /<span class="stat-n">\$40\.00<\/span><span class="stat-l">Sales<\/span>[\s\S]*?<span class="stat-d up">▲ new<\/span>/);
  reset();
  order({ cents: 1000, at: now - HOUR });
  order({ cents: 4000, at: now - 8 * DAY });
  assert.match(await page(), /<span class="stat-n">\$10\.00<\/span><span class="stat-l">Sales<\/span>[\s\S]*?<span class="stat-d down">▼ 75%<\/span>/);
});

test('buyers: new, returning and sign-ups', async () => {
  reset();
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO users (email, name, password_hash, created_at, is_admin) VALUES ('new1@x.com', 'N1', 'x', ?, 0), ('new2@x.com', 'N2', 'x', ?, 0)").run(now - DAY, now - 2 * DAY);
  order({ cents: 1000, at: now - HOUR });                     // the customer has bought before...
  order({ cents: 1000, at: now - 30 * DAY });                 // ...so they are returning
  const html = await page();
  assert.match(html, /<span class="stat-n">1<\/span><span class="stat-l">Buyers<\/span>\s*<span class="stat-s">0 new · 1 returning<\/span>\s*<span class="stat-s">2 sign-ups<\/span>/);
});

test('To send or ship: what to send, to whom, and how long since payment (orange, then red)', async () => {
  reset();
  const now = Date.now();
  const code = product('Gift Code'); const mug = product('Mug', { digital: 0 });
  order({ name: 'Fresh Pay', lines: [[code, 1]], paidAt: now - 20 * 60000 });                          // 20 min
  order({ name: 'Soon Late', lines: [[code, 2]], paidAt: now - 8 * HOUR });                            // 8 h: orange
  order({ name: 'Very Late', lines: [[code, 1]], gid: '987654321 (2043)', paidAt: now - 3 * DAY });    // 3 days: red
  order({ name: 'Parcel Pal', digital: 0, province: 'Siem Reap', lines: [[mug, 1], [code, 2]], paidAt: now - 2 * HOUR });
  const c = card(await page(), 'To send or ship');
  assert.match(c, /<span class="count-pill hot">4<\/span>/);
  assert.match(c, /Very Late[\s\S]*Soon Late[\s\S]*Parcel Pal[\s\S]*Fresh Pay/); // longest wait first
  assert.match(c, /<span class="age bad">3 days<\/span>/);
  assert.match(c, /<span class="age warn">8 h<\/span>/);
  assert.match(c, /<span class="age ">2 h<\/span>/);
  assert.match(c, /<span class="age ">20 min<\/span>/);
  assert.match(c, /Send the code or link · Gift Code ×1 · Game \/ player ID: 987654321 \(2043\)/);
  assert.match(c, /Ship to Siem Reap · Mug ×1, Gift Code ×2/);
  assert.match(c, /Paid, but waiting for you\. Time shown is how long since payment\./);
  assert.match(c, /<a href="\/orders\/\d+">#\d{5}<\/a> · Very Late/); // each order links to its own page, where you act on it
});

test('To send or ship: shows eight and says how many more', async () => {
  reset();
  const code = product('Gift Code');
  for (let i = 0; i < 11; i++) order({ name: `Buyer ${i}`, lines: [[code, 1]], paidAt: Date.now() - i * HOUR });
  const c = card(await page(), 'To send or ship');
  assert.match(c, /<span class="count-pill hot">11<\/span>/);
  assert.equal((c.match(/<li>/g) || []).length, 8);
  assert.match(c, /and 3 more/);
});

test('an order leaves "To send or ship" once you act on it', async () => {
  reset();
  const code = product('Gift Code');
  const id = order({ name: 'Soon Sent', lines: [[code, 1]], paidAt: Date.now() - HOUR });
  const a = await admin();
  assert.match(card((await a.req('/admin')).html, 'To send or ship'), /Soon Sent/);
  await a.submit(`/orders/${id}`, `/admin/orders/${id}/delivery`, { delivery_info: 'LOGIN: a / b' });  // the code is typed in
  const after = card((await a.req('/admin')).html, 'To send or ship');
  assert.doesNotMatch(after, /Soon Sent/);
  assert.match(after, /Nothing is waiting to be sent\./);
});

test('Waiting for payment: oldest first, what each is holding, and when it is getting stale', async () => {
  reset();
  const now = Date.now();
  const link = product('Gemini Link', { mode: 'items' });
  const stale = order({ status: 'pending', name: 'Stale One', cents: 450, at: now - 4 * DAY, method: 'aba' });
  order({ status: 'pending', name: 'Day Old', cents: 900, at: now - 30 * HOUR, method: 'wing' });
  order({ status: 'pending', name: 'Just Now', cents: 250, at: now - 5 * 60000, method: 'cod' });
  db.prepare('INSERT INTO stock_items (product_id, value, order_id, created_at) VALUES (?, ?, ?, 1), (?, ?, ?, 1)').run(link, 'a', stale, link, 'b', stale);
  const c = card(await page(), 'Waiting for payment');
  assert.match(c, /<span class="count-pill hot">3<\/span>/);
  assert.match(c, /Stale One[\s\S]*Day Old[\s\S]*Just Now/);
  assert.match(c, /\$4\.50 · ABA Pay \/ KHQR · holds 2 items/);
  assert.match(c, /\$9\.00 · Wing/);
  assert.match(c, /<span class="age bad">4 days<\/span>/);
  assert.match(c, /<span class="age warn">30 h<\/span>/);
  assert.match(c, /<span class="age ">5 min<\/span>/);
  assert.match(c, /<a class="btn ghost small" href="\/admin\/orders\?status=pending">View<\/a>/);
  assert.match(c, /2 links or codes are held by unpaid orders\. Cancel orders nobody will pay for to free them\./);
});

test('Running low: how many days are left at the current pace', async () => {
  reset();
  const now = Date.now();
  const fast = product('Fast Seller', { stock: 20 }); const one = product('Last Day', { stock: 2 }); product('Sold Out', { stock: 0 });
  order({ lines: [[fast, 70]], at: now - DAY });    // 5 a day: 4 days left
  order({ lines: [[one, 28]], at: now - DAY });     // 2 a day: 1 day left
  const c = card(await page(), 'Running low');
  assert.match(c, /<span class="count-pill hot">3<\/span>/);
  assert.match(c, /Sold Out[\s\S]*Out of stock/);
  assert.match(c, /Last Day[\s\S]*about 1 day left[\s\S]*Fast Seller[\s\S]*about 4 days left/);
  assert.match(c, /Add stock to these in the Products menu\./);
  assert.ok(c.indexOf('Sold Out') < c.indexOf('Last Day') && c.indexOf('Last Day') < c.indexOf('Fast Seller'));
});

test('sales by payment method and by category: bars, amounts and shares', async () => {
  reset();
  const games = Number(db.prepare("INSERT INTO categories (name, name_km, created_at) VALUES ('Games', 'ហ្គេម', 1)").run().lastInsertRowid);
  const dia = product('Diamonds', { cat: games }); const loose = product('Loose Thing');
  order({ cents: 7500, method: 'aba', lines: [[dia, 3, 2500]] });
  order({ cents: 2500, method: 'wing', lines: [[loose, 1, 2500]] });
  const html = await page();
  const pm = card(html, 'Sales by payment method');
  assert.match(pm, /ABA Pay \/ KHQR[\s\S]*<strong>\$75\.00<\/strong> <span class="muted-sm">75% · 1 order<\/span>/);
  assert.match(pm, /Wing[\s\S]*<strong>\$25\.00<\/strong> <span class="muted-sm">25% · 1 order<\/span>/);
  assert.match(pm, /<div class="fill" style="width:100%">[\s\S]*<div class="fill" style="width:33%">/); // the biggest fills its bar
  const cat = card(html, 'Sales by category');
  assert.match(cat, /Games[\s\S]*<strong>\$75\.00<\/strong> <span class="muted-sm">75% · 3 sold<\/span>/);
  assert.match(cat, /No category[\s\S]*<strong>\$25\.00<\/strong>/);
});

test('best sellers and slow movers', async () => {
  reset();
  const now = Date.now();
  const hit = product('Big Hit', { created: now - 90 * DAY }); const ok = product('Steady', { created: now - 90 * DAY });
  product('Dusty', { created: now - 90 * DAY, stock: 12 }); product('Newcomer', { created: now - DAY });
  order({ lines: [[hit, 7, 150]] }); order({ lines: [[ok, 2, 300]] });
  const c = card(await page(), 'Best sellers');
  assert.match(c, /<ol class="rank"><li><span>Big Hit<\/span>\s*<span><strong>7 sold<\/strong> <span class="muted-sm">\$10\.50<\/span><\/span><\/li><li><span>Steady<\/span>/);
  assert.match(c, /Not selling \(no sale in 30 days\)<\/h3>[\s\S]*Dusty[\s\S]*12 in stock/);
  assert.doesNotMatch(c, /Newcomer/); // too new to judge
  assert.match(c, /On sale for over 30 days without a sale: maybe lower the price, or hide it\./);
});

test('"paid at" is recorded the first time an order is paid, and the Dashboard waits from then', async () => {
  reset();
  const code = product('Gift Code');
  const placed = Date.now() - 3 * DAY;
  const a = await admin();
  const setStatus = (id, status) => a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status });
  const paidAt = (id) => db.prepare('SELECT paid_at FROM orders WHERE id = ?').get(id).paid_at;

  const o1 = order({ status: 'pending', lines: [[code, 1]], at: placed, name: 'Paid Today' });
  assert.equal(paidAt(o1), null);
  const before = Date.now();
  await setStatus(o1, 'paid');
  const first = paidAt(o1);
  assert.ok(first >= before && first <= Date.now());
  const c = card((await a.req('/admin')).html, 'To send or ship');
  assert.match(c, /Paid Today/);
  assert.match(c, /<span class="age ">\d+ min<\/span>/); // minutes since payment, not "3 days" since the order was placed
  assert.doesNotMatch(c, /3 days/);

  await new Promise((r) => setTimeout(r, 15));
  await setStatus(o1, 'shipped'); await setStatus(o1, 'delivered'); await setStatus(o1, 'paid');
  assert.equal(paidAt(o1), first, 'later changes never move it');

  const o2 = order({ status: 'pending' }); await setStatus(o2, 'delivered');
  assert.ok(paidAt(o2) > 0, 'skipping straight to delivered still records it');
  const o3 = order({ status: 'pending' }); await setStatus(o3, 'cancelled');
  assert.equal(paidAt(o3), null, 'cancelling an unpaid order is not a payment');
  const o4 = order({ status: 'paid' }); await setStatus(o4, 'cancelled');
  assert.equal(paidAt(o4), null); // cancelling never invents a payment time
});

test('everything shown is escaped: customer, product, player ID, category, province', async () => {
  reset();
  const evil = '<img src=x onerror=alert(1)>';
  const cat = Number(db.prepare('INSERT INTO categories (name, created_at) VALUES (?, 1)').run(evil).lastInsertRowid);
  const p = product(evil, { cat, stock: 1 });
  order({ name: evil, gid: evil, lines: [[p, 1]], paidAt: Date.now() });
  order({ status: 'pending', name: evil, lines: [[p, 1]] });
  order({ digital: 0, province: 'Kampot', name: evil, lines: [[p, 1]], paidAt: Date.now() });
  const html = await page('?range=30d');
  assert.doesNotMatch(html, /<img src=x/);
  assert.ok((html.match(/&lt;img src=x onerror=alert\(1\)&gt;/g) || []).length >= 8);
});

test('the Dashboard is in Khmer: period names, headings, units and day names', async () => {
  reset();
  const now = Date.now();
  const code = product('Gift Code', { km: 'កូដអំណោយ' });
  order({ lines: [[code, 1]], paidAt: now - 5 * 60000, name: 'Khmer Buyer' });
  order({ lines: [[code, 1]], paidAt: now - 8 * HOUR, name: 'Late Buyer' });
  order({ status: 'pending', at: now - 3 * DAY, name: 'Old Pending' });
  const html = await page('', 'km');
  for (const text of ['ថ្ងៃនេះ', '៧ ថ្ងៃចុងក្រោយ', '៣០ ថ្ងៃចុងក្រោយ', 'ខែនេះ', 'ត្រូវការយកចិត្តទុកដាក់', 'ត្រូវផ្ញើ ឬដឹកជញ្ជូន', 'កំពុងរង់ចាំការបង់ប្រាក់',
    'ការលក់តាមពេលវេលា', 'ការលក់តាមវិធីទូទាត់', 'លក់ដាច់បំផុត', 'ការលក់តាមក្រុមផលិតផល', 'ការបញ្ជាទិញជាមធ្យម', 'អ្នកទិញ', 'ផ្ញើកូដ ឬតំណ']) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /<span class="age warn">8 ម៉ោង<\/span>/);
  assert.match(html, /<span class="age ">5 នាទី<\/span>/);
  assert.match(html, /<span class="age bad">3 ថ្ងៃ<\/span>/);
  assert.match(html, /កូដអំណោយ ×1/); // Khmer product name
  const days = [...html.matchAll(/<span class="bar-day">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.equal(days.length, 7);
  assert.ok(days.every((d) => /[ក-៿]/.test(d)), `Khmer day names expected: ${days}`);
});

test('still read-only: no forms or inputs at all, and no link into Products or Categories', async () => {
  reset();
  const p = product('Linked?', { stock: 1 });
  order({ lines: [[p, 1]], paidAt: Date.now() }); order({ status: 'pending' });
  const html = await page('?range=30d');
  assert.equal((html.match(/<form/g) || []).length, 0);
  assert.doesNotMatch(html, /<input[^>]*name="(?!_csrf)/);
  const menu = html.match(/<nav class="bottom"[\s\S]*?<\/nav>/)[0];
  const hrefs = [...html.replace(menu, '').matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs.filter((h) => /^\/admin\/(products|categories)/.test(h)), []);
  for (const h of hrefs) assert.match(h, /^(\/orders\/\d+|\/admin\/orders(\?status=pending)?|\/admin\/delivery|\/admin\/payments(#topups)?|\/admin\/customers|\/admin(\?range=\w+)?|\/admin\?(range=\w+&)?chart=profit|\/lang\/\w+\?next=.*|\/|\/favicon\.png|\/apple-touch-icon\.png|\/manifest\.webmanifest|\/style\.css\?v=[0-9a-f]{10})$/, h);
  assert.doesNotMatch(html, /Add stock<\/a>|\+ Add stock|Add product|Edit<\/a>/);
});

test('customers and guests cannot see any of it, whatever period they ask for', async () => {
  const c = browser();
  await c.submit('/login', null, { email: 'cust@shop.com', password: pw });
  for (const q of ['', '?range=today', '?range=30d', '?range=month']) {
    assert.equal((await c.req(`/admin${q}`)).status, 403, q);
    assert.equal((await browser().req(`/admin${q}`)).location, '/login', q);
  }
});

test('a busy shop still opens quickly and the page stays a sensible size', async () => {
  reset();
  const now = Date.now();
  const cat = Number(db.prepare("INSERT INTO categories (name, created_at) VALUES ('Busy', 1)").run().lastInsertRowid);
  const ids = Array.from({ length: 150 }, (_, i) => product(`Product ${i}`, { stock: i % 12, cat, created: now - 90 * DAY }));
  db.exec('BEGIN');
  for (let i = 0; i < 1200; i++) {
    order({ status: ['paid', 'pending', 'delivered', 'shipped', 'cancelled'][i % 5], cents: 100 + (i % 50) * 10, at: now - (i % 40) * DAY - (i % 24) * HOUR,
      method: ['aba', 'wing', 'acleda', 'cod'][i % 4], lines: [[ids[i % 150], 1 + (i % 3)]], paidAt: now - (i % 24) * HOUR });
  }
  db.exec('COMMIT');
  const a = await admin();
  for (const range of ['', '?range=today', '?range=30d', '?range=month']) {
    const t0 = Date.now();
    const res = await a.req(`/admin${range}`);
    assert.equal(res.status, 200, range);
    assert.ok(Date.now() - t0 < 2500, `${range} took ${Date.now() - t0} ms`);
    assert.ok(res.html.length < 250000, `${range} page is ${res.html.length} bytes`);
  }
});
