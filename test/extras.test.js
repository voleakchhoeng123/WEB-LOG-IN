// Buy again, saved player IDs, reviews, "Tell me when it's back" and the customer's own Telegram updates.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const pw = 'correct-horse-9';
let fake, server, base, db, notifier, tgActions;
const sent = []; // { chat_id, text } sent to Telegram
let updates = []; // what the next getUpdates returns

before(async () => {
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      const b = JSON.parse(body || '{}');
      if (/getMe$/.test(req.url)) return res.end(JSON.stringify({ ok: true, result: { username: 'sellingkh_bot' } }));
      if (/getUpdates$/.test(req.url)) { const u = updates; updates = []; return res.end(JSON.stringify({ ok: true, result: u })); }
      if (/sendMessage$/.test(req.url)) sent.push({ chat_id: String(b.chat_id), text: b.text });
      res.end(JSON.stringify({ ok: true, result: {} }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, khrRate: 4100, baseUrl: 'http://shop.test',
    telegram: { token: '1:t', chatId: '-100', apiBase: `http://127.0.0.1:${fake.address().port}` } });
  ({ notifier, tgActions } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
});
after(() => { notifier.stop(); tgActions.stop(); server.close(); fake.close(); });
beforeEach(async () => {
  await notifier.idle();
  sent.length = 0; updates = [];
  db.exec(`DELETE FROM stock_log; DELETE FROM activity_log; DELETE FROM wallet_log; DELETE FROM reviews; DELETE FROM stock_watch; DELETE FROM tg_links; DELETE FROM notices; DELETE FROM telegram_queue; DELETE FROM order_items; DELETE FROM orders;
    DELETE FROM stock_alerts; DELETE FROM products; DELETE FROM sessions; DELETE FROM users WHERE is_admin = 0;`);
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
const customer = async (email = 'dara@gmail.com', name = 'Sok Dara') => {
  const b = browser();
  await b.submit('/register', null, { name, email, password: pw, confirm: pw });
  return { b, id: db.prepare('SELECT id FROM users WHERE email = ?').get(email).id };
};
const admin = async () => { const b = browser(); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const product = (name, { stock = 5, type = 'topup', price = 500 } = {}) => Number(db.prepare(`INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, active, created_at)
  VALUES (?, ?, ?, 1, ?, 'count', 1, 1)`).run(name, price, stock, type).lastInsertRowid);
const order = (userId, productId, { status = 'paid', qty = 1, accountId = '' } = {}) => {
  const id = Number(db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate, ship_name, ship_phone, ship_province, ship_address, is_digital, account_info, created_at)
    VALUES (?, ?, 'wallet', 500, 0, 500, 4100, 'Dara', '012345678', '', '', 1, ?, ?)`).run(userId, status, accountId, Date.now()).lastInsertRowid);
  db.prepare("INSERT INTO order_items (order_id, product_id, name, unit_price_cents, qty) VALUES (?, ?, (SELECT name FROM products WHERE id = ?), 500, ?)").run(id, productId, productId, qty);
  return id;
};

test('Buy again puts a past order back in the cart, skipping what is sold out', async () => {
  const { b, id } = await customer();
  const a = product('Diamonds 100'); const gone = product('Old pass', { stock: 0 });
  const o = order(id, a, { qty: 2 });
  db.prepare("INSERT INTO order_items (order_id, product_id, name, unit_price_cents, qty) VALUES (?, ?, 'Old pass', 500, 1)").run(o, gone);
  const page = (await b.req(`/orders/${o}`)).html;
  assert.match(page, new RegExp(`action="/orders/${o}/reorder"`));
  assert.match((await b.req('/orders')).html, /Buy again/);
  const r = await b.submit(`/orders/${o}`, `/orders/${o}/reorder`, {});
  assert.equal(r.location, '/cart');
  const cart = (await b.req('/cart')).html;
  assert.match(cart, /Diamonds 100/); assert.match(cart, /Not available right now: Old pass/);
  // someone else's order cannot be reordered
  const other = await customer('other@gmail.com', 'Other');
  assert.equal((await other.b.submit('/shop', `/orders/${o}/reorder`, {})).status, 404);
});

test('checkout fills in the last player ID and offers the earlier ones', async () => {
  const { b, id } = await customer();
  const p = product('Diamonds 100');
  order(id, p, { accountId: '11111 (2001)' }); order(id, p, { accountId: '22222 (2002)' });
  await b.submit(`/shop/${p}`, '/cart/add', { product_id: String(p), qty: '1' });
  const co = (await b.req('/checkout')).html;
  assert.match(co, /name="account_id"[^>]*value="22222 \(2002\)"/);
  assert.match(co, /<datalist id="saved-ids"><option value="22222 \(2002\)"><option value="11111 \(2001\)">/);
  assert.match(co, /data-fill="account_id" data-value="11111 \(2001\)"/);
});

test('only buyers can review; stars show on the product and the shop; the shop can hide a review', async () => {
  const { b, id } = await customer();
  const p = product('Diamonds 100');
  // not bought yet: no form, and posting is refused
  assert.doesNotMatch((await b.req(`/shop/${p}`)).html, /name="rating"/);
  await b.submit(`/shop/${p}`, `/shop/${p}/review`, { rating: '5', body: 'Great' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
  order(id, p, { status: 'pending' }); // an unpaid order does not count
  assert.doesNotMatch((await b.req(`/shop/${p}`)).html, /name="rating"/);
  order(id, p);
  assert.match((await b.req(`/shop/${p}`)).html, /You bought this/);
  assert.equal((await b.submit(`/shop/${p}`, `/shop/${p}/review`, { rating: '9' })).location, `/shop/${p}#reviews`);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0); // 9 stars is not a thing
  await b.submit(`/shop/${p}`, `/shop/${p}/review`, { rating: '4', body: 'Fast <b>code</b>' });
  await b.submit(`/shop/${p}`, `/shop/${p}/review`, { rating: '5', body: 'Fast <b>code</b>' }); // edits, not a second review
  const page = (await b.req(`/shop/${p}`)).html;
  assert.match(page, /Sok D\./); assert.doesNotMatch(page, /Sok Dara<\/strong>/); // first name and initial only
  assert.match(page, /Fast &lt;b&gt;code&lt;\/b&gt;/);
  assert.match(page, /Rated 5\.0 out of 5 by 1 customers/);
  assert.match((await b.req('/shop')).html, /class="rating-line"/);
  // admin hides it
  const a = await admin();
  const list = (await a.req('/admin/products/reviews')).html;
  assert.match(list, /Fast &lt;b&gt;code/);
  const rid = db.prepare('SELECT id FROM reviews').get().id;
  await a.submit('/admin/products/reviews', `/admin/products/reviews/${rid}/hide`, {});
  assert.doesNotMatch((await browser().req(`/shop/${p}`)).html, /Fast &lt;b&gt;code/);
  assert.match((await a.req('/admin/activity')).html, /Hid a review of Diamonds 100/);
  // the customer can remove their own
  await b.submit(`/shop/${p}`, `/shop/${p}/review`, { delete: '1' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
});

test('"Tell me when it is back" tells the customer once when stock returns', async () => {
  const { b, id } = await customer();
  const p = product('Netflix 1 month', { stock: 0, type: 'subscription' });
  assert.match((await b.req('/shop')).html, new RegExp(`href="/shop/${p}#notify"`));
  assert.match((await b.req(`/shop/${p}`)).html, /Tell me when it is back/);
  await b.submit(`/shop/${p}`, `/shop/${p}/watch`, {});
  assert.match((await b.req(`/shop/${p}`)).html, /Stop telling me/);
  const a = await admin();
  await a.submit(`/admin/products/${p}/add-stock`, `/admin/products/${p}/add-stock`, { quantity: '3' });
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(p).stock, 3);
  await new Promise((r) => setTimeout(r, 50));
  const n = db.prepare("SELECT * FROM notices WHERE user_id = ? AND kind = 'stock.back'").all(id);
  assert.equal(n.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_watch').get().n, 0); // told once
  const acct = (await b.req('/account')).html;
  assert.match(acct, /Netflix 1 month is back in stock\./); assert.match(acct, new RegExp(`href="/shop/${p}"`));
});

test('a customer links Telegram with a one-time link and gets their updates there; /stop turns it off', async () => {
  const { b, id } = await customer();
  assert.match((await b.req('/account')).html, /Link Telegram/);
  const r = await b.submit('/account', '/account/telegram/link', {});
  const m = /^https:\/\/t\.me\/sellingkh_bot\?start=([A-Za-z0-9_-]{32})$/.exec(r.location);
  assert.ok(m, r.location);
  // a wrong token links nothing
  updates = [{ update_id: 1, message: { chat: { id: 555, type: 'private' }, from: { first_name: 'Dara' }, text: '/start wrongwrongwrongwrongwrong' } }];
  await tgActions.poll();
  assert.equal(db.prepare('SELECT tg_chat_id FROM users WHERE id = ?').get(id).tg_chat_id, null);
  assert.match(sent.at(-1).text, /expired/);
  // the real one
  updates = [{ update_id: 2, message: { chat: { id: 555, type: 'private' }, from: { first_name: 'Dara' }, text: `/start ${m[1]}` } }];
  await tgActions.poll();
  assert.equal(db.prepare('SELECT tg_chat_id FROM users WHERE id = ?').get(id).tg_chat_id, '555');
  assert.match(sent.at(-1).text, /Linked to your SELLING KH account/);
  assert.match((await b.req('/account')).html, /Telegram updates are on/);
  // used once only
  updates = [{ update_id: 3, message: { chat: { id: 777, type: 'private' }, from: { first_name: 'X' }, text: `/start ${m[1]}` } }];
  await tgActions.poll();
  assert.equal(db.prepare('SELECT tg_chat_id FROM users WHERE id = ?').get(id).tg_chat_id, '555');
  // an update reaches their chat
  sent.length = 0;
  const p = product('Diamonds 100'); const o = order(id, p, { status: 'pending' });
  const a = await admin();
  await a.submit(`/orders/${o}`, `/admin/orders/${o}/status`, { status: 'paid' });
  await new Promise((res) => setTimeout(res, 100));
  const mine = sent.filter((s) => s.chat_id === '555');
  assert.equal(mine.length, 1); assert.match(mine[0].text, /payment was received/); assert.match(mine[0].text, new RegExp(`http://shop\\.test/orders/${o}`));
  // /stop
  updates = [{ update_id: 4, message: { chat: { id: 555, type: 'private' }, from: {}, text: '/stop' } }];
  await tgActions.poll();
  assert.equal(db.prepare('SELECT tg_chat_id FROM users WHERE id = ?').get(id).tg_chat_id, null);
  assert.match((await b.req('/account')).html, /Link Telegram/);
});
