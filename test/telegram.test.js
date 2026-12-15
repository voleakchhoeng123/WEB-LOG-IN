// Telegram stock alerts, tested against a fake Telegram server that records every message it is sent.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const staff = require('../src/staff');

const TOKEN = '123456:SECRET-bot-token';
const CHAT = '-1001234567890';
const pw = 'correct-horse-9';

let fake, fakeUrl, sent, mode;       // the fake Telegram: what it received, and how it should answer
let server, base, db, notifier;

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', r));
before(async () => {
  sent = []; mode = 'ok';
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      sent.push({ path: req.url, body: body ? JSON.parse(body) : {} });
      res.setHeader('content-type', 'application/json');
      if (mode === 'unauthorized') { res.statusCode = 401; return res.end(JSON.stringify({ ok: false, description: `Unauthorized for ${TOKEN}` })); }
      res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
    });
  });
  await listen(fake);
  fakeUrl = `http://127.0.0.1:${fake.address().port}`;
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false,
    telegram: { token: TOKEN, chatId: CHAT, apiBase: fakeUrl } });
  notifier = built.notifier;
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  const add = (email, role) => db.prepare('INSERT INTO users (email, name, password_hash, created_at, is_admin, staff_role, permissions) VALUES (?, ?, ?, 1, 1, ?, ?)')
    .run(email, role, bcrypt.hashSync(pw, 4), role, staff.ROLES[role].perms.join(','));
  add('mgr@shop.com', 'manager'); add('sup@shop.com', 'support');
});
after(() => { notifier.stop(); server.close(); fake.close(); });
beforeEach(async () => { await notifier.idle(); sent.length = 0; mode = 'ok'; db.exec('DELETE FROM stock_alerts; DELETE FROM settings; DELETE FROM activity_log; DELETE FROM stock_log; DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM sessions; DELETE FROM users WHERE email = \'buyer@gmail.com\';'); });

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
const login = async (email = 'boss@shop.com', lang) => { const b = browser(lang); await b.submit('/login', null, { email, password: pw }); return b; };
const waitFor = async (cond, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 15)); } return cond(); };
const settle = () => new Promise((r) => setTimeout(r, 120)); // long enough for "after the answer" work to finish

const product = (name, stock, extra = {}) => Number(db.prepare('INSERT INTO products (name, name_km, price_cents, stock, active, created_at) VALUES (?, ?, 500, ?, ?, ?)')
  .run(name, extra.km ?? null, stock, extra.active ?? 1, Date.now()).lastInsertRowid);
const setStock = (a, id, n) => a.submit(`/admin/products/${id}/add-stock`, `/admin/products/${id}/stock`, { stock: String(n) });
const texts = () => sent.map((m) => m.body.text);

// ---------------------------------------------------------------- when messages go out
test('a message goes out when a product reaches the low level, with the product and the count', async () => {
  const id = product('Gemini', 9); const a = await login();
  await setStock(a, id, 6); await settle();
  assert.equal(sent.length, 0);                       // still above 5
  await setStock(a, id, 5);
  assert.ok(await waitFor(() => sent.length === 1), 'one message');
  const m = sent[0];
  assert.equal(m.path, `/bot${TOKEN}/sendMessage`);
  assert.equal(m.body.chat_id, CHAT); assert.equal(m.body.parse_mode, 'HTML');
  assert.match(m.body.text, /LOW STOCK ALERT<\/b>\n\nProduct: Gemini\nAvailable: 5\n\n⏰ \d{4}-\d\d-\d\d \d\d:\d\d [AP]M\n\n<a href=\"http:\/\/localhost:3000\/shop\/\d+\">🛒 BUY NOW<\/a>$/); assert.equal(m.body.reply_markup, undefined); // no BUY NOW button on plain http
  assert.equal(db.prepare('SELECT level FROM stock_alerts WHERE product_id = ?').get(id).level, 'low');
});

test('one message per drop: not repeated while the stock stays low; one more when it runs out', async () => {
  const id = product('Netflix', 9); const a = await login();
  await setStock(a, id, 4); await waitFor(() => sent.length === 1);
  await setStock(a, id, 3); await setStock(a, id, 2); await settle();
  assert.equal(sent.length, 1);                      // still low: nothing new
  await setStock(a, id, 0);
  assert.ok(await waitFor(() => sent.length === 2));
  assert.match(texts()[1], /LOW STOCK ALERT<\/b>\n\nProduct: Netflix\nAvailable: 0\n\n⏰ \d{4}-\d\d-\d\d \d\d:\d\d [AP]M$/);
  await setStock(a, id, 0); await settle();
  assert.equal(sent.length, 2);                      // still out: nothing new
});

test('after restocking above the level it starts over; a partial restock does not message', async () => {
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('notify.restock', '0', 1)").run(); // only the low-stock alerts are counted here
  const id = product('Steam', 3); const a = await login();
  await setStock(a, id, 3); await waitFor(() => sent.length === 1);
  await setStock(a, id, 20); await settle();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_alerts').get().n, 0);   // forgotten: it is fine again
  await setStock(a, id, 4);
  assert.ok(await waitFor(() => sent.length === 2));                              // dropped again: a new message
  await setStock(a, id, 0); await waitFor(() => sent.length === 3);
  await setStock(a, id, 2); await settle();                                       // out -> low is good news, not an alert
  assert.equal(sent.length, 3);
  await setStock(a, id, 0);
  assert.ok(await waitFor(() => sent.length === 4));                              // low -> out again
  assert.match(texts()[3], /Available: 0/);
});

test('a real sale triggers it: buying the product down to the low level sends the alert', async () => {
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES ('Sale item', 500, 0, 1, 'link', 'items', ?)").run(Date.now()).lastInsertRowid);
  for (let i = 1; i <= 7; i++) db.prepare('INSERT INTO stock_items (product_id, value, created_at) VALUES (?, ?, ?)').run(id, `item-${i}`, Date.now());
  db.prepare('UPDATE products SET stock = 7 WHERE id = ?').run(id);
  const b = browser();
  await b.submit('/register', null, { name: 'Buyer', email: 'buyer@gmail.com', password: pw, confirm: pw });
  const buy = async () => {
    await b.submit('/shop', '/cart/add', { product_id: String(id), qty: '1' });
    return b.submit('/checkout', null, { name: 'Sok Secret', phone: '096555111', contact: '@sok_secret', payment: 'manual' });
  };
  const stockAlerts = () => texts().filter((x) => /LOW STOCK ALERT/.test(x)); // each sale also sends a "new order" message
  await buy(); await settle(); assert.equal(stockAlerts().length, 0);   // 6 left: still fine
  await buy();                                                          // 5 left: this sale makes it low
  assert.ok(await waitFor(() => stockAlerts().length === 1), 'the sale that made it low sent the alert');
  assert.match(stockAlerts()[0], /Product: Sale item\nAvailable: 5/);
  const all = stockAlerts().join('\n'); // stock alerts carry no customer data (the order message does, on purpose)
  for (const secret of ['buyer@gmail.com', '096555111', 'Sok Secret', '@sok_secret']) assert.ok(!all.includes(secret), `the message must not contain ${secret}`);
});

test('several products becoming low together: one message each, out of stock first; hidden products stay quiet', async () => {
  const a1 = product('Alpha', 4); const b1 = product('Bravo', 0); product('Charlie', 3, { active: 0 }); product('Delta', 50);
  await notifier.scan();
  assert.equal(sent.length, 2);
  assert.match(texts()[0], /Product: Bravo\nAvailable: 0/); assert.match(texts()[1], /Product: Alpha\nAvailable: 4/);
  assert.doesNotMatch(texts().join(), /Charlie|Delta/);
  await notifier.scan(); assert.equal(sent.length, 2); // nothing new
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(a1); await notifier.scan();   // hiding it forgets it
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_alerts WHERE product_id = ?').get(a1).n, 0);
  void b1;
});

test('names are escaped for Telegram, and the Khmer name is shown too', async () => {
  product('<b>Evil</b> & Co', 2, { km: 'ឈ្មោះខ្មែរ'});
  await notifier.scan();
  assert.match(texts()[0], /Product: &lt;b&gt;Evil&lt;\/b&gt; &amp; Co \(ឈ្មោះខ្មែរ\)\nAvailable: 2/);
  assert.doesNotMatch(texts()[0], /<b>Evil/);
});

// ---------------------------------------------------------------- settings
test('alerts can be turned off, and the low level can be changed (1 to 100); bad values change nothing', async () => {
  const id = product('Tunable', 8); const a = await login();
  await a.submit('/admin/notifications', null, { threshold: '10' });                     // enabled box not ticked = off
  await settle();
  await notifier.scan(); assert.equal(sent.length, 0);
  await a.submit('/admin/notifications', null, { enabled: '1', threshold: '10' });
  assert.ok(await waitFor(() => sent.length === 1));                                    // 8 <= 10 now counts as low
  assert.match(texts()[0], /Product: Tunable\nAvailable: 8/);
  for (const bad of ['0', '101', 'abc', '', '2.5']) {
    const r = await a.submit('/admin/notifications', null, { enabled: '1', threshold: bad });
    assert.equal(r.status, 400, bad); assert.match(r.html, /whole number from 1 to 100/);
  }
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'notify.threshold'").get().value, '10');
  assert.match((await a.req('/admin/activity?group=payments')).html, /Changed the Telegram alerts: stock (off|on, low at 10)/);
  void id;
});

test('adding stock sends a message with the product, how much was added and the new count', async () => {
  const id = product('Restocked', 2); const a = await login();
  await a.submit(`/admin/products/${id}/add-stock`, `/admin/products/${id}/add-stock`, { quantity: '10' });
  assert.ok(await waitFor(() => texts().some((x) => /STOCK UPDATED/.test(x))));
  assert.match(texts().find((x) => /STOCK UPDATED/.test(x)), /^📦 <b>STOCK UPDATED<\/b>\n\nProduct: Restocked\nAdded: \+10\nPrevious Stock: 2\nNew Stock: 12\nAvailable: 12\n\n⏰ /);
  await setStock(a, id, 15);
  assert.ok(await waitFor(() => texts().some((x) => /Added: \+3\nPrevious Stock: 12\nNew Stock: 15/.test(x))));
  const n = texts().length; await setStock(a, id, 9); await settle();
  assert.ok(!texts().slice(n).some((x) => /STOCK UPDATED/.test(x)), 'lowering stock is not "added"');
  // list products: pasting items
  const listId = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES ('Codes', 500, 0, 1, 'link', 'items', ?)").run(Date.now()).lastInsertRowid);
  await a.submit(`/admin/products/${listId}/items`, null, { items: 'a1\na2\na3' });
  assert.ok(await waitFor(() => texts().some((x) => /Product: Codes\nAdded: \+3\nPrevious Stock: 0\nNew Stock: 3\nAvailable: 3/.test(x))));
  // switched off: nothing
  await a.submit('/admin/notifications', null, { enabled: '1', threshold: '5' });
  const m = texts().length;
  await a.submit(`/admin/products/${id}/add-stock`, `/admin/products/${id}/add-stock`, { quantity: '1' }); await settle(); await notifier.idle();
  assert.ok(!texts().slice(m).some((x) => /STOCK UPDATED/.test(x)));
});

test('without a public address, the BUY NOW link goes in the message text (Telegram refuses localhost buttons)', async () => {
  const { createNotifier } = require('../src/telegram');
  const { createSettings } = require('../src/settings');
  const n = createNotifier({ db, settings: createSettings(db), baseUrl: 'http://localhost:3000', telegram: { token: TOKEN, chatId: CHAT, apiBase: fakeUrl } });
  const id = product('Local', 50);
  n.queue('restock', id, { n: 1, old: 49, new: 50 }); await n.scan(); await n.idle();
  const m = sent.find((x) => /STOCK UPDATED/.test(x.body.text));
  assert.equal(m.body.reply_markup, undefined);
  assert.match(m.body.text, new RegExp(`\n\n<a href="http://localhost:3000/shop/${id}">🛒 BUY NOW</a>$`));
});

test('the BUY NOW link can be set on the Notifications page; localhost is refused; a repeated name is shown once', async () => {
  const id = product('Same', 50, { km: 'Same' }); const a = await login();
  for (const bad of ['http://localhost:3000', 'http://127.0.0.1:3000', 'sellingkh', 'ftp://sellingkh.com']) {
    const r = await a.submit('/admin/notifications', null, { enabled: '1', threshold: '5', restock: '1', shop_url: bad });
    assert.equal(r.status, 400, bad); assert.match(r.html, /public web address/);
  }
  await a.submit('/admin/notifications', null, { enabled: '1', threshold: '5', restock: '1', shop_url: 'https://sellingkh.com/' });
  await a.submit(`/admin/products/${id}/add-stock`, `/admin/products/${id}/add-stock`, { quantity: '1' });
  assert.ok(await waitFor(() => sent.some((x) => /STOCK UPDATED/.test(x.body.text))));
  const m = sent.find((x) => /STOCK UPDATED/.test(x.body.text));
  assert.match(m.body.text, /Product: Same\n/);
  assert.deepEqual(m.body.reply_markup, { inline_keyboard: [[{ text: '🛒 BUY NOW', url: `https://sellingkh.com/shop/${id}` }]] });
  assert.match((await a.req('/admin/notifications')).html, /value="https:\/\/sellingkh\.com"/);
});

test('a price change sends PRICE UPDATED, with You Save when it goes down', async () => {
  const id = product('Priced', 20); const a = await login();
  const edit = async (price) => {
    const page = await a.req(`/admin/products/${id}/edit`);
    const val = (n) => page.html.match(new RegExp(`name="${n}"[^>]*value="([^"]*)"`))?.[1] ?? '';
    return a.req(`/admin/products/${id}`, { method: 'POST', form: { _csrf: page.html.match(/name="_csrf" value="([^"]+)"/)[1], name: 'Priced', price, description: '', active: '1', kind: 'physical', cost: val('cost') } });
  };
  await edit('5.30');
  assert.ok(await waitFor(() => texts().some((x) => /PRICE UPDATED/.test(x))));
  assert.match(texts().find((x) => /PRICE UPDATED/.test(x)), /^💰 <b>PRICE UPDATED<\/b>\n\nProduct: Priced\nOld Price: 5\.00 USD\nNew Price: 5\.30 USD\nChange: \+0\.30 USD\n\n⏰ /);
  await edit('5.10');
  assert.ok(await waitFor(() => texts().some((x) => /New Price: 5\.10 USD\nYou Save: 0\.20 USD/.test(x))));
});

test('product messages get a BUY NOW button once the shop has an https address', async () => {
  const { createNotifier } = require('../src/telegram');
  const { createSettings } = require('../src/settings');
  const n = createNotifier({ db, settings: createSettings(db), baseUrl: 'https://sellingkh.com', telegram: { token: TOKEN, chatId: CHAT, apiBase: fakeUrl } });
  const id = product('Buyable', 50);
  n.queue('restock', id, { n: 5, old: 45, new: 50 });
  await n.scan(); await n.idle();
  const m = sent.find((x) => /STOCK UPDATED/.test(x.body.text));
  assert.deepEqual(m.body.reply_markup, { inline_keyboard: [[{ text: '🛒 BUY NOW', url: `https://sellingkh.com/shop/${id}` }]] });
});

test('the test message and the report buttons send to Telegram; the report lists what is low', async () => {
  const low = product('Lowish', 3); product('Fine', 40);
  db.prepare("INSERT INTO stock_alerts (product_id, level, notified_at) VALUES (?, 'low', 1)").run(low); // already announced: these buttons are what is being tested
  const a = await login();
  const t1 = await a.submit('/admin/notifications', '/admin/notifications/test', {});
  assert.equal(t1.location, '/admin/notifications');
  assert.equal(sent.length, 1); assert.match(texts()[0], /SELLING KH<\/b>: Telegram alerts are working/);
  assert.match((await a.req('/admin/notifications')).html, /Last message sent/);
  await a.submit('/admin/notifications', '/admin/notifications/report', {});
  assert.equal(sent.length, 2); assert.match(texts()[1], /Low-stock report/); assert.match(texts()[1], /Lowish<\/b>: only 3 left/); assert.doesNotMatch(texts()[1], /Fine/);
  assert.match((await a.req('/admin/notifications')).html, /Report sent|Last message sent/);
  db.prepare("UPDATE products SET stock = 40 WHERE name = 'Lowish'").run();
  await a.submit('/admin/notifications', '/admin/notifications/report', {});
  assert.match(texts()[2], /every product has more than 5 in stock/);
});

// ---------------------------------------------------------------- when Telegram says no (or cannot be reached)
test('a refused message is not marked as sent, is explained on the page, and never shows the token', async () => {
  product('Refused', 2);
  mode = 'unauthorized';
  await notifier.scan();
  assert.equal(sent.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_alerts').get().n, 0);             // it will be tried again
  const a = await login();
  const page = (await a.req('/admin/notifications')).html;
  assert.match(page, /The last message failed/); assert.match(page, /Unauthorized for \*\*\*/);
  assert.doesNotMatch(page, new RegExp(TOKEN.split(':')[1])); assert.doesNotMatch(page, new RegExp(TOKEN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  // it waits a while before trying again, so a wrong token is not hammered every minute...
  mode = 'ok'; await notifier.scan(); assert.equal(sent.length, 1);
  // ...and once Telegram works (the test message succeeds) the pending alert goes out
  await a.submit('/admin/notifications', '/admin/notifications/test', {});
  await notifier.scan();
  assert.ok(texts().some((t) => /Product: Refused\nAvailable: 2/.test(t)));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_alerts').get().n, 1);
});

test('if Telegram cannot be reached at all, the shop carries on normally', async () => {
  const lonely = openDb(':memory:');
  const built = createApp({ sessionSecret: 'y'.repeat(40), db: lonely, rateLimit: false, telegram: { token: TOKEN, chatId: CHAT, apiBase: 'http://127.0.0.1:1' } });
  lonely.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Offline', 500, 2, 1)").run();
  const srv = await new Promise((r) => { const s = built.app.listen(0, '127.0.0.1', () => r(s)); });
  const res = await fetch(`http://127.0.0.1:${srv.address().port}/shop`);
  assert.equal(res.status, 200);
  await built.notifier.scan();                                   // must not throw
  const last = built.notifier.last();
  assert.equal(last.ok, false); assert.match(last.error, /Could not reach Telegram/); assert.ok(!last.error.includes(TOKEN));
  srv.close();
});

// ---------------------------------------------------------------- not set up, permissions, language
test('without a bot in .env the page explains how to set one up, nothing is sent, and the buttons say so', async () => {
  const bare = openDb(':memory:');
  const built = createApp({ sessionSecret: 'z'.repeat(40), db: bare, rateLimit: false });
  assert.equal(built.notifier.configured, false);
  bare.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  bare.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Quiet', 500, 1, 1)").run();
  const srv = await new Promise((r) => { const s = built.app.listen(0, '127.0.0.1', () => r(s)); });
  const b2 = `http://127.0.0.1:${srv.address().port}`;
  const jar = {}; const call = async (p, o = {}) => { const res = await fetch(b2 + p, { redirect: 'manual', ...o, headers: { ...(o.headers || {}), cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); } return { status: res.status, location: res.headers.get('location'), html: await res.text() }; };
  const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o) });
  const tok = (h) => h.match(/name="_csrf" value="([^"]+)"/)[1];
  await call('/login', form({ _csrf: tok((await call('/login')).html), email: 'boss@shop.com', password: pw }));
  const page = (await call('/admin/notifications')).html;
  assert.match(page, /<span class="badge cancelled">Not set up<\/span>/); assert.match(page, /@BotFather/); assert.match(page, /TELEGRAM_BOT_TOKEN=/); assert.match(page, /TELEGRAM_CHAT_ID=/);
  assert.doesNotMatch(page, /Send a test message/);
  const r = await call('/admin/notifications/test', form({ _csrf: tok(page) }));
  assert.equal(r.location, '/admin/notifications');
  assert.match((await call('/admin/notifications')).html, /Telegram is not set up yet/);
  await built.notifier.scan(); assert.equal(built.notifier.last(), null);
  srv.close();
});

test('the page shows where alerts go and the recent ones, never the token', async () => {
  const id = product('Recent', 2);
  await notifier.scan();
  const a = await login();
  const page = (await a.req('/admin/notifications')).html;
  assert.match(page, /<span class="badge paid">Connected<\/span>/); assert.match(page, new RegExp(`<strong>${CHAT}</strong>`));
  assert.match(page, new RegExp(`href="/admin/products/${id}/items">Recent</a>`)); assert.match(page, /Only 2 left/);
  assert.doesNotMatch(page, /SECRET-bot-token/);
  assert.match(page, /<p class="back-row"><a class="btn ghost small" href="\/admin\/more">← More<\/a><\/p>/);
  assert.match((await a.req('/admin/more')).html, /<li><a href="\/admin\/notifications"><span>Notifications<\/span>/);
});

test('only people with the Notifications permission can open it: Managers yes, Support no, customers and guests no', async () => {
  const m = await login('mgr@shop.com'); const s = await login('sup@shop.com');
  assert.equal((await m.req('/admin/notifications')).status, 200);
  assert.equal((await s.req('/admin/notifications')).status, 403);
  assert.doesNotMatch((await s.req('/admin/more')).html, /\/admin\/notifications/);
  const csrf = s.csrf((await s.req('/admin/more')).html);
  for (const p of ['/admin/notifications', '/admin/notifications/test', '/admin/notifications/report']) assert.equal((await s.req(p, { method: 'POST', form: { _csrf: csrf, threshold: '50' } })).status, 403, p);
  assert.equal(sent.length, 0);
  assert.equal((await browser().req('/admin/notifications')).location, '/login');
  assert.ok(staff.PERMISSIONS.some((p) => p.key === 'notifications'));
  assert.ok(staff.ROLES.manager.perms.includes('notifications') && !staff.ROLES.support.perms.includes('notifications'));
});

test('the Notifications page is in Khmer, and the once-a-minute check can be started and stopped', async () => {
  const k = await login('boss@shop.com', 'km');
  const html = (await k.req('/admin/notifications')).html;
  assert.match(html, /<html lang="km">/); assert.match(html, /បានភ្ជាប់/); assert.match(html, /ការជូនដំណឹងស្តុក/);
  notifier.start(); notifier.start(); notifier.stop();                 // safe to call twice, and it never keeps the process alive
});

test('on a live https site a low-stock message has a BUY NOW button (not when it is out of stock)', async () => {
  const { createNotifier } = require('../src/telegram');
  const { createSettings } = require('../src/settings');
  const d = openDb(':memory:');
  d.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Linked', 500, 1, 1)").run();
  const n = createNotifier({ db: d, settings: createSettings(d), baseUrl: 'https://shop.example/', telegram: { token: TOKEN, chatId: CHAT, apiBase: fakeUrl } });
  await n.scan();
  assert.deepEqual(sent[0].body.reply_markup, { inline_keyboard: [[{ text: '🛒 BUY NOW', url: 'https://shop.example/shop/1' }]] });
  d.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Gone', 500, 0, 1)").run();
  await n.scan();
  assert.equal(sent[1].body.reply_markup, undefined); // nothing to buy
});

test('the setup steps show the <your token> placeholder as text (it must not be swallowed as an HTML tag)', async () => {
  const bare = openDb(':memory:');
  const built = createApp({ sessionSecret: 'w'.repeat(40), db: bare, rateLimit: false });
  bare.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  const srv = await new Promise((r) => { const s = built.app.listen(0, '127.0.0.1', () => r(s)); });
  const b2 = `http://127.0.0.1:${srv.address().port}`;
  const jar = {}; const call = async (p, o = {}) => { const res = await fetch(b2 + p, { redirect: 'manual', ...o, headers: { ...(o.headers || {}), cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); } return { html: await res.text() }; };
  await call('/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: (await call('/login')).html.match(/name="_csrf" value="([^"]+)"/)[1], email: 'boss@shop.com', password: pw }) });
  const html = (await call('/admin/notifications')).html;
  assert.match(html, /bot&lt;your token&gt;\/getUpdates/);
  assert.doesNotMatch(html, /<your token>/);
  srv.close();
});
