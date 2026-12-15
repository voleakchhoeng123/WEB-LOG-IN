// Quick edit: every product on one page (photo, price, your cost, stock), saved with one "Save all".
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const pw = 'correct-horse-9';
let server, base, db, notifier;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, khrRate: 4100 });
  ({ notifier } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('c@shop.com', 'Dara', ?, 1)").run(bcrypt.hashSync(pw, 4));
});
after(() => { notifier.stop(); server.close(); });
beforeEach(() => {
  db.exec(`DELETE FROM telegram_queue; DELETE FROM activity_log; DELETE FROM stock_log; DELETE FROM stock_items; DELETE FROM product_photos;
    DELETE FROM stock_watch; DELETE FROM products; DELETE FROM sessions;`);
});

function browser() {
  const jar = new Map([['lang', 'en']]);
  async function req(p, { method = 'GET', form, multipart } = {}) {
    const headers = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (form) headers['content-type'] = 'application/x-www-form-urlencoded';
    const res = await fetch(base + p, { method, redirect: 'manual', headers, body: multipart || (form ? new URLSearchParams(form) : undefined) });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return { status: res.status, location: res.headers.get('location'), html: await res.text() };
  }
  const csrfOf = (html) => html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  // Opens the quick edit page, changes the given fields, and sends the whole form (as the browser would).
  async function save(change = {}, photos = {}) {
    const page = await req('/admin/products/quick-edit');
    const fd = new FormData();
    fd.append('_csrf', csrfOf(page.html));
    for (const [, name, value] of page.html.matchAll(/<input (?:type="hidden" )?name="((?:price|cost|stock|was)_\d+)" value="([^"]*)"/g)) {
      fd.append(name, Object.hasOwn(change, name) ? change[name] : value);
    }
    for (const [name, buf] of Object.entries(photos)) fd.append(name, new Blob([buf], { type: 'image/png' }), 'p.png');
    return { page, res: await req('/admin/products/quick-edit', { method: 'POST', multipart: fd }) };
  }
  const login = async (email) => { const p = await req('/login'); await req('/login', { method: 'POST', form: { _csrf: csrfOf(p.html), email, password: pw } }); };
  return { req, save, login };
}
const admin = async () => { const b = browser(); await b.login('boss@shop.com'); return b; };
const product = (name, { price = 1000, cost = null, stock = 0, mode = 'count' } = {}) => Number(db.prepare(`INSERT INTO products (name, price_cents, cost_cents, stock, is_digital, product_type, delivery_mode, active, created_at)
  VALUES (?, ?, ?, ?, 1, 'link', ?, 1, 1)`).run(name, price, cost, stock, mode).lastInsertRowid);
const row = (id) => db.prepare('SELECT price_cents, cost_cents, stock, photo_at FROM products WHERE id = ?').get(id);

test('shows every product with what is missing, and is linked from Products', async () => {
  const a = product('Gift card', { price: 1000, cost: 600, stock: 3 });
  product('Netflix', { price: 450 });
  const listed = product('Codes', { mode: 'items' });
  const b = await admin();
  assert.match((await b.req('/admin/products')).html, /href="\/admin\/products\/quick-edit"/);
  const { html, status } = await b.req('/admin/products/quick-edit');
  assert.equal(status, 200);
  assert.match(html, /enctype="multipart\/form-data"/);
  assert.match(html, /3 without a photo/); assert.match(html, /2 without your cost/); assert.match(html, /2 out of stock/);
  assert.match(html, new RegExp(`name="price_${a}" value="10.00"`)); assert.match(html, new RegExp(`name="cost_${a}" value="6.00"`));
  assert.match(html, /\$4\.00<\/span><div class="muted-sm">40%/); // profit 10.00 - 6.00
  // A product delivered from a list keeps its stock as the list: no number box, a link to add codes instead.
  assert.doesNotMatch(html, new RegExp(`name="stock_${listed}"`));
  assert.match(html, new RegExp(`href="/admin/products/${listed}/items"`));
  // Customers cannot open it.
  const c = browser(); await c.login('c@shop.com');
  assert.notEqual((await c.req('/admin/products/quick-edit')).status, 200);
});

test('Save all changes price, cost, stock and photo together, and logs it', async () => {
  const a = product('Gift card', { price: 1000, stock: 0 });
  const n = product('Netflix', { price: 450, stock: 5 });
  const b = await admin();
  const { res } = await b.save({ [`price_${a}`]: '12.5', [`cost_${a}`]: '7.25', [`stock_${a}`]: '20' }, { [`photo_${n}`]: PNG });
  assert.equal(res.status, 302); assert.equal(res.location, '/admin/products/quick-edit');
  assert.deepEqual({ ...row(a), photo_at: null }, { price_cents: 1250, cost_cents: 725, stock: 20, photo_at: null });
  assert.ok(row(n).photo_at); assert.equal(row(n).stock, 5); assert.equal(row(n).price_cents, 450);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM stock_log WHERE product_id = ? AND old_stock = 0 AND new_stock = 20').get(a).n, 1);
  const kinds = db.prepare('SELECT action FROM activity_log ORDER BY id').all().map((r) => r.action);
  assert.ok(kinds.includes('product.price') && kinds.includes('stock.set') && kinds.includes('product.edited'), kinds.join());
  assert.match((await b.req('/admin/products/quick-edit')).html, /Saved changes to 2 products\./);
  // A cost can be cleared again.
  await b.save({ [`cost_${a}`]: '' });
  assert.equal(row(a).cost_cents, null);
  // Nothing typed: nothing changes.
  await b.save();
  assert.match((await b.req('/admin/products/quick-edit')).html, /Nothing changed\./);
});

test('one bad row means nothing is saved, and the typed values come back', async () => {
  const a = product('Gift card', { price: 1000 });
  const n = product('Netflix', { price: 450 });
  const b = await admin();
  const { res } = await b.save({ [`price_${a}`]: '9.00', [`cost_${n}`]: 'abc', [`stock_${a}`]: '-1' }, { [`photo_${a}`]: Buffer.from('not a picture at all') });
  assert.equal(res.status, 400);
  assert.match(res.html, /Nothing was saved/);
  assert.match(res.html, /Your cost must be a number like 8\.00, or empty\./);
  assert.match(res.html, /Stock must be a whole number from 0 to 999999\./);
  assert.match(res.html, /Please choose a picture \(JPG, PNG or WebP\)\./);
  assert.match(res.html, new RegExp(`name="price_${a}" value="9.00"`)); // what they typed is kept
  assert.deepEqual({ ...row(a) }, { price_cents: 1000, cost_cents: null, stock: 0, photo_at: null });
  assert.equal(row(n).cost_cents, null);
});

test('a sale since the page opened is never overwritten; untouched stock is left alone', async () => {
  const a = product('Gift card', { stock: 10 });
  const b = await admin();
  // The page is opened at 10, then a customer buys one (9), then the admin saves a price change only.
  const page = await b.req('/admin/products/quick-edit');
  db.prepare('UPDATE products SET stock = 9 WHERE id = ?').run(a);
  const csrf = page.html.match(/name="_csrf" value="([^"]+)"/)[1];
  const send = (stock) => { const fd = new FormData(); for (const [k, v] of Object.entries({ _csrf: csrf, [`price_${a}`]: '11.00', [`cost_${a}`]: '', [`was_${a}`]: '10', [`stock_${a}`]: stock })) fd.append(k, v); return b.req('/admin/products/quick-edit', { method: 'POST', multipart: fd }); };
  assert.equal((await send('10')).status, 302);
  assert.equal(row(a).stock, 9); assert.equal(row(a).price_cents, 1100);
  // The admin did change the number, from a stale page: refused, nothing saved, the real stock shown.
  const r = await send('50');
  assert.equal(r.status, 400); assert.match(r.html, /Stock changed since you opened this page \(it is now 9\)/);
  assert.equal(row(a).stock, 9);
});
