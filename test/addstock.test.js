// The "Add stock" flow: visible on the dashboard and product list, for number products and list products.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db;
const pw = 'correct-horse-9';
before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, payments: { aba: 'ABA 000 111 222' } });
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
const customer = async () => {
  const b = browser();
  await b.submit('/register', null, { name: `Buyer ${++n}`, email: `a${n}@gmail.com`, password: pw, confirm: pw });
  return b;
};
const admin = async (lang) => { const b = browser(lang); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const fresh = () => db.exec('DELETE FROM stock_log; DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products');
const make = (name, { type = 'subscription', mode = 'manual', stock = 5 } = {}) => Number(db.prepare(
  'INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES (?, 500, ?, ?, ?, ?, ?)')
  .run(name, stock, type === 'physical' ? 0 : 1, type === 'physical' ? null : type, mode, Date.now()).lastInsertRowid);
const prod = (id) => db.prepare('SELECT * FROM products WHERE id = ?').get(id);
const logs = () => db.prepare('SELECT old_stock, new_stock, admin_id FROM stock_log ORDER BY id').all().map((r) => ({ ...r }));

test('the Products list has an Add stock link for every product; the Dashboard has none', async () => {
  fresh();
  const plain = make('Plain Product', { type: 'physical', stock: 3 });
  const list = make('Listed Product', { type: 'link', mode: 'items', stock: 0 });
  const a = await admin();

  const products = (await a.req('/admin/products')).html;
  assert.match(products, new RegExp(`<a class="btn ghost small add-stock-link" href="/admin/products/${plain}/add-stock">Add stock</a>`));
  assert.match(products, new RegExp(`<a class="btn ghost small add-stock-link" href="/admin/products/${list}/items">Add stock</a>`));
  assert.match(products, new RegExp(`href="/admin/products/${plain}/edit">Edit</a>`));
  const dash = (await a.req('/admin')).html;
  assert.doesNotMatch(dash, /add-stock|\/items"|\+ Add stock|name="stock"/); // the Dashboard is a summary: no stock actions
  // the exact-number correction lives on the product's Add stock page instead
  const page = (await a.req(`/admin/products/${plain}/add-stock`)).html;
  assert.match(page, /<h2>Correct the stock<\/h2>/);
  assert.match(page, /name="was" value="3"/);
  assert.match(page, /id="exact" name="stock" type="number" min="0" max="999999" value="3"/);
});

test('number product: the Add stock page shows the stock and adds a quantity', async () => {
  fresh();
  const id = make('Numbered', { type: 'physical', stock: 5 });
  const a = await admin();
  const page = (await a.req(`/admin/products/${id}/add-stock`)).html;
  assert.match(page, /<h1>Stock for Numbered<\/h1>/);
  assert.match(page, /<span class="stat-n">5<\/span><span class="stat-l">In stock now<\/span>/);
  assert.match(page, /How many do you want to add\?/);
  assert.doesNotMatch(page, /use-list/); // a physical product has no "list of links" option

  const r = await a.submit(`/admin/products/${id}/add-stock`, null, { quantity: '20' });
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin/products'); // back to the Products list
  assert.equal(prod(id).stock, 25);
  assert.deepEqual(logs(), [{ old_stock: 5, new_stock: 25, admin_id: 1 }]);
  const list = (await a.req('/admin/products')).html;
  assert.match(list, /Added 20 to the stock of Numbered\. Stock is now 25\./);
  assert.match(list, /<strong>25<\/strong>/);
  // the Dashboard only reports it
  assert.match((await a.req('/admin')).html, /<strong>5 → 25<\/strong>/);
  assert.match((await a.req(`/admin/products/${id}/add-stock`)).html, /id="exact" name="stock" type="number" min="0" max="999999" value="25"/);
});

test('adding stock adds to what is there now, so a sale made a moment ago is never overwritten', async () => {
  fresh();
  const id = make('Race', { stock: 10 });
  const a = await admin();
  const page = await a.req(`/admin/products/${id}/add-stock`); // opened when stock was 10...
  db.prepare('UPDATE products SET stock = 7 WHERE id = ?').run(id); // ...then 3 were sold
  await a.req(`/admin/products/${id}/add-stock`, { method: 'POST', form: { _csrf: a.csrf(page.html), quantity: '5' } });
  assert.equal(prod(id).stock, 12); // 7 + 5, not 10 + 5
  assert.deepEqual(logs(), [{ old_stock: 7, new_stock: 12, admin_id: 1 }]);
});

test('bad quantities are refused and change nothing', async () => {
  fresh();
  const id = make('Strict', { stock: 5 });
  const a = await admin();
  for (const bad of ['0', '-3', 'abc', '1.5', '1e3', '', ' ', '1000000', '5; DROP TABLE products']) {
    const r = await a.submit(`/admin/products/${id}/add-stock`, null, { quantity: bad });
    assert.equal(r.status, 302, JSON.stringify(bad));
    assert.equal(prod(id).stock, 5, JSON.stringify(bad));
  }
  assert.match((await a.req(`/admin/products/${id}/add-stock`)).html, /Please enter how many to add \(1 to 999999\)/);
  db.prepare('UPDATE products SET stock = 999990 WHERE id = ?').run(id);
  await a.submit(`/admin/products/${id}/add-stock`, null, { quantity: '20' }); // would pass the cap
  assert.equal(prod(id).stock, 999990);
  assert.match((await a.req(`/admin/products/${id}/add-stock`)).html, /more than 999999/);
  assert.deepEqual(logs(), []);
  await a.submit(`/admin/products/${id}/add-stock`, null, { quantity: '9' }); // right up to the cap is fine
  assert.equal(prod(id).stock, 999999);
});

test('a digital number product offers to switch to a list; the switch keeps the rule that stock = items', async () => {
  fresh();
  const id = make('Gemini', { type: 'subscription', mode: 'manual', stock: 5 }); // like a product made before lists existed
  const a = await admin();
  const page = (await a.req(`/admin/products/${id}/add-stock`)).html;
  assert.match(page, /Does each customer need their own link, code or login\?/);
  assert.match(page, new RegExp(`action="/admin/products/${id}/use-list"`));

  const r = await a.submit(`/admin/products/${id}/add-stock`, `/admin/products/${id}/use-list`, {});
  assert.equal(r.status, 302);
  assert.equal(r.location, `/admin/products/${id}/items`);
  assert.deepEqual({ mode: prod(id).delivery_mode, stock: prod(id).stock }, { mode: 'items', stock: 0 }); // 5 -> 0 items so far
  assert.deepEqual(logs(), [{ old_stock: 5, new_stock: 0, admin_id: 1 }]);
  const items = (await a.req(`/admin/products/${id}/items`)).html;
  assert.match(items, /Now add the links or codes/);
  assert.match(items, /<h2>Add stock<\/h2>/);

  await a.submit(`/admin/products/${id}/items`, null, { items: 'www.geminilink1.com\nwww.geminilink2.com' });
  assert.equal(prod(id).stock, 2);
  // the Add stock page of a list product is its items page
  assert.equal((await a.req(`/admin/products/${id}/add-stock`)).location, `/admin/products/${id}/items`);
  // switching again changes nothing
  const again = await a.submit(`/admin/products/${id}/items`, `/admin/products/${id}/use-list`, {});
  assert.equal(again.location, `/admin/products/${id}/items`);
  assert.equal(prod(id).stock, 2);
});

test('a physical product cannot be switched to a list', async () => {
  fresh();
  const id = make('Mug', { type: 'physical', stock: 4 });
  const a = await admin();
  const page = await a.req(`/admin/products/${id}/add-stock`);
  const r = await a.req(`/admin/products/${id}/use-list`, { method: 'POST', form: { _csrf: a.csrf(page.html) } });
  assert.equal(r.status, 302);
  assert.deepEqual({ mode: prod(id).delivery_mode, stock: prod(id).stock }, { mode: 'manual', stock: 4 });
  assert.match((await a.req(`/admin/products/${id}/add-stock`)).html, /Only digital products can use a list/);
});

test('new product form: paste the stock right there (automatic delivery)', async () => {
  fresh();
  const a = await admin();
  const form = (await a.req('/admin/products/new')).html;
  assert.match(form, /<textarea id="items" name="items"/);
  assert.match(form, /Add stock now: one link or code per line/);

  const r = await a.submit('/admin/products/new', '/admin/products', {
    name: 'Gemini', price: '5', type: 'link', delivery: 'items', active: '1', items: 'www.geminilink1.com\nwww.geminilink2.com' });
  assert.equal(r.status, 302);
  const p = db.prepare("SELECT * FROM products WHERE name = 'Gemini'").get();
  assert.equal(r.location, '/admin/products'); // creating a product ends in the Products list
  assert.equal(p.stock, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_items WHERE product_id = ?').get(p.id).n, 2);
  assert.match((await a.req(r.location)).html, /Product added\. Added 2 items\. Stock is now 2\./);
  assert.ok(p.id);
  assert.deepEqual(logs(), [{ old_stock: 0, new_stock: 2, admin_id: 1 }]);
});

test('a bad pasted list on the new-product form creates nothing and keeps what was typed', async () => {
  fresh();
  const a = await admin();
  const r = await a.submit('/admin/products/new', '/admin/products', {
    name: 'Half Made', price: '5', type: 'link', delivery: 'items', active: '1', items: `fine\n${'x'.repeat(501)}` });
  assert.equal(r.status, 400);
  assert.match(r.html, /500 characters or fewer/);
  assert.match(r.html, /value="Half Made"/);
  assert.match(r.html, /<textarea id="items"[^>]*>fine\n/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_items').get().n, 0);
});

test('pasted items are ignored unless the product really is list-based; no list means add them later', async () => {
  fresh();
  const a = await admin();
  await a.submit('/admin/products/new', '/admin/products', { name: 'Plain', price: '1', type: 'subscription', delivery: 'manual', stock: '3', items: 'ignored' });
  await a.submit('/admin/products/new', '/admin/products', { name: 'Mug', price: '1', type: 'physical', delivery: 'items', stock: '2', items: 'ignored' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_items').get().n, 0);
  assert.equal(db.prepare("SELECT stock FROM products WHERE name = 'Plain'").get().stock, 3);
  assert.equal(db.prepare("SELECT stock FROM products WHERE name = 'Mug'").get().stock, 2);

  const r = await a.submit('/admin/products/new', '/admin/products', { name: 'Empty List', price: '1', type: 'link', delivery: 'items', active: '1' });
  const p = db.prepare("SELECT * FROM products WHERE name = 'Empty List'").get();
  assert.equal(r.location, '/admin/products');
  assert.equal(p.stock, 0);
  assert.match((await a.req(r.location)).html, /Product added\. Add its links or codes with Add stock\./);
});

test('a long list can be pasted into the new-product form by an admin only', async () => {
  fresh();
  const a = await admin();
  const big = Array.from({ length: 600 }, (_, i) => `https://example.com/invite/${String(i).padStart(4, '0')}/${'x'.repeat(60)}`).join('\n');
  const r = await a.submit('/admin/products/new', '/admin/products', { name: 'Bulk', price: '1', type: 'link', delivery: 'items', active: '1', items: big });
  assert.equal(r.status, 302);
  assert.equal(db.prepare("SELECT stock FROM products WHERE name = 'Bulk'").get().stock, 600);

  const C = await customer();
  const token = C.csrf((await C.req('/shop')).html);
  assert.equal((await C.req('/admin/products', { method: 'POST', form: { _csrf: token, name: 'Nope', price: '1', items: big } })).status, 413);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n, 1);
});

test('the edit form shows the stock and links to Add stock', async () => {
  fresh();
  const plain = make('Edit Plain', { stock: 6 });
  const list = make('Edit List', { type: 'link', mode: 'items', stock: 0 });
  const a = await admin();
  const e1 = (await a.req(`/admin/products/${plain}/edit`)).html;
  assert.match(e1, new RegExp(`<strong>6</strong> · <a href="/admin/products/${plain}/add-stock">Add stock</a>`));
  const e2 = (await a.req(`/admin/products/${list}/edit`)).html;
  assert.match(e2, new RegExp(`<strong>0</strong> items · <a href="/admin/products/${list}/items">Add stock</a>`));
  for (const html of [e1, e2]) assert.doesNotMatch(html, /admin#inventory|name="stock"/); // nothing points to the Dashboard
});

test('only admins can use any Add stock page or action', async () => {
  fresh();
  const id = make('Guarded', { stock: 5 });
  const C = await customer();
  const token = C.csrf((await C.req('/shop')).html);
  for (const p of [`/admin/products/${id}/add-stock`, `/admin/products/${id}/items`]) {
    assert.equal((await C.req(p)).status, 403, p);
    assert.equal((await browser().req(p)).location, '/login', p);
  }
  for (const [p, f] of [[`/admin/products/${id}/add-stock`, { quantity: '50' }], [`/admin/products/${id}/use-list`, {}]]) {
    assert.equal((await C.req(p, { method: 'POST', form: { _csrf: token, ...f } })).status, 403, p);
  }
  assert.deepEqual({ stock: prod(id).stock, mode: prod(id).delivery_mode }, { stock: 5, mode: 'manual' });
  assert.deepEqual(logs(), []);
});

test('the whole flow for a product that was made before lists: switch, add two links, sell one', async () => {
  fresh();
  const id = make('Gemini', { type: 'subscription', mode: 'manual', stock: 5 });
  const a = await admin();
  await a.submit(`/admin/products/${id}/add-stock`, `/admin/products/${id}/use-list`, {});
  await a.submit(`/admin/products/${id}/items`, null, { items: 'www.geminilink1.com\nwww.geminilink2.com' });
  assert.equal(prod(id).stock, 2);

  const B = await customer();
  await B.submit('/shop', '/cart/add', { product_id: id, qty: 1 });
  const placed = await B.submit('/checkout', null, { name: 'Sok', phone: '012345678', contact: '@sokdara', payment: 'aba' });
  assert.equal(placed.status, 302);
  assert.equal(prod(id).stock, 1);
  assert.doesNotMatch((await B.req(placed.location)).html, /geminilink1/); // not before it is paid
  await a.submit(placed.location, `/admin/orders/${placed.location.split('/').pop()}/status`, { status: 'paid' });
  const seen = (await B.req(placed.location)).html;
  assert.match(seen, /www\.geminilink1\.com/);
  assert.doesNotMatch(seen, /geminilink2/);
});

test('Add stock is in Khmer too', async () => {
  fresh();
  const plain = make('Khmer Plain', { stock: 2 });
  const a = await admin('km');
  const page = (await a.req(`/admin/products/${plain}/add-stock`)).html;
  assert.match(page, /តើអ្នកចង់បន្ថែមប៉ុន្មាន/);
  assert.match(page, /ប្រើបញ្ជីតំណ ឬកូដ/);
  assert.match((await a.req('/admin/products')).html, /បន្ថែមស្តុក/);
});

test('the product form is wired so only the relevant stock field is shown', async () => {
  const fs = require('node:fs'); const path = require('node:path');
  fresh();
  const a = await admin();
  const form = (await a.req('/admin/products/new')).html;
  for (const id of ['type', 'delivery', 'delivery-field', 'stock-number', 'stock-list']) assert.match(form, new RegExp(`id="${id}"`), id);
  assert.match(form, /<div id="stock-number">[\s\S]*name="stock"/);
  assert.match(form, /<div class="field" id="stock-list">[\s\S]*name="items"/);
  assert.match(form, /<script src="\/app\.js\?v=[0-9a-f]{10}" defer><\/script>/);

  // the script that does the showing/hiding (no inline scripts are allowed by the site's security policy)
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  for (const needle of ["getElementById('delivery-field')", "getElementById('stock-number')", "getElementById('stock-list')", "'link', 'giftcard', 'license'"]) {
    assert.ok(js.includes(needle), needle);
  }
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8'), /\[hidden\] \{ display:none !important; \}/);
  // and with no script at all every field is still on the page, so the server rules stay the safety net
  assert.doesNotMatch(form, /<[^>]*\shidden(\s|=|>)/); // no element starts out hidden (the security token is an input of type="hidden", which is different)

  // the edit form has the delivery question but no stock inputs to hide
  const id = make('Editing', { stock: 3 });
  const edit = (await a.req(`/admin/products/${id}/edit`)).html;
  assert.match(edit, /id="delivery-field"/);
  assert.doesNotMatch(edit, /id="stock-number"|id="stock-list"/);
});
