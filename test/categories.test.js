// Product categories: managed in Products, chosen on the product form, used by shoppers to browse.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db;
const pw = 'correct-horse-9';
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
  return { req, submit, csrf };
}
const admin = async (lang) => { const b = browser(lang); await b.submit('/login', null, { email: 'boss@shop.com', password: pw }); return b; };
const reset = () => db.exec('DELETE FROM stock_log; DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM categories');
const cat = (name, name_km = null) => Number(db.prepare('INSERT INTO categories (name, name_km, created_at) VALUES (?, ?, ?)').run(name, name_km, Date.now()).lastInsertRowid);
const prod = (name, { category = null, active = 1, stock = 5, type = 'physical' } = {}) => Number(db.prepare(
  'INSERT INTO products (name, price_cents, stock, active, is_digital, product_type, category_id, created_at) VALUES (?, 100, ?, ?, ?, ?, ?, ?)')
  .run(name, stock, active, type === 'physical' ? 0 : 1, type === 'physical' ? null : type, category, Date.now()).lastInsertRowid);
const catOf = (id) => db.prepare('SELECT category_id FROM products WHERE id = ?').get(id).category_id;
// The category chip bar (the type chip bar has a different label, so this only finds category chips).
const chips = (html) => [...(html.match(/<p class="filters" role="group" aria-label="(?:Filter by category|ត្រងតាមក្រុម)">([\s\S]*?)<\/p>/)?.[1] || '').matchAll(/<a class="chip[^"]*" href="([^"]*)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[2], m[1]]);

test('admin adds a category with an optional Khmer name', async () => {
  reset();
  const a = await admin();
  const page = (await a.req('/admin/categories')).html;
  assert.match(page, /<h1>Categories<\/h1>/);
  assert.match(page, /No categories yet\./);
  const r = await a.submit('/admin/categories', null, { name: '  Games  ', name_km: 'ហ្គេម' });
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin/categories');
  const row = db.prepare('SELECT * FROM categories').get();
  assert.deepEqual({ name: row.name, km: row.name_km }, { name: 'Games', km: 'ហ្គេម' }); // trimmed
  const after = (await a.req('/admin/categories')).html;
  assert.match(after, /Category added\./);
  assert.match(after, /Games<div class="muted-sm" lang="km">ហ្គេម<\/div>/);
  await a.submit('/admin/categories', null, { name: 'Streaming' });
  assert.equal(db.prepare("SELECT name_km FROM categories WHERE name = 'Streaming'").get().name_km, null);
});

test('category names are validated and unique (ignoring upper / lower case)', async () => {
  reset();
  cat('Games');
  const a = await admin();
  const bad = [['', /category name/], ['x'.repeat(61), /category name/], ['games', /already exists/], ['GAMES', /already exists/], ['  Games ', /already exists/]];
  for (const [name, expect] of bad) {
    const r = await a.submit('/admin/categories', null, { name });
    assert.equal(r.status, 400, JSON.stringify(name));
    assert.match(r.html, expect);
  }
  assert.equal((await a.submit('/admin/categories', null, { name: 'Fine', name_km: 'x'.repeat(61) })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM categories').get().n, 1);
  // typed text is kept so it need not be retyped
  assert.match((await a.submit('/admin/categories', null, { name: 'games', name_km: 'ខ្មែរ' })).html, /value="games"[\s\S]*value="ខ្មែរ"/);
  assert.throws(() => db.prepare("INSERT INTO categories (name, created_at) VALUES ('GaMeS', 1)").run(), /UNIQUE/); // and the database agrees
});

test('renaming a category', async () => {
  reset();
  const games = cat('Games'); cat('Streaming');
  const a = await admin();
  assert.match((await a.req(`/admin/categories/${games}/edit`)).html, /<h1>Edit category<\/h1>[\s\S]*value="Games"/);
  await a.submit(`/admin/categories/${games}/edit`, `/admin/categories/${games}`, { name: 'Gaming', name_km: 'ហ្គេម' });
  assert.equal(db.prepare('SELECT name FROM categories WHERE id = ?').get(games).name, 'Gaming');
  await a.submit(`/admin/categories/${games}/edit`, `/admin/categories/${games}`, { name: 'GAMING' }); // only the case changes: allowed
  assert.equal(db.prepare('SELECT name FROM categories WHERE id = ?').get(games).name, 'GAMING');
  const clash = await a.submit(`/admin/categories/${games}/edit`, `/admin/categories/${games}`, { name: 'streaming' });
  assert.equal(clash.status, 400);
  assert.match(clash.html, /already exists/);
  assert.equal(db.prepare('SELECT name FROM categories WHERE id = ?').get(games).name, 'GAMING');
  assert.equal((await a.req('/admin/categories/9999/edit')).status, 404);
});

test('deleting a category keeps its products, which then have no category', async () => {
  reset();
  const games = cat('Games'); const other = cat('Other');
  const a1 = prod('Diamonds', { category: games }); const a2 = prod('Hidden Game', { category: games, active: 0 }); const b1 = prod('Mug', { category: other });
  const a = await admin();
  assert.match((await a.req(`/admin/categories/${games}/edit`)).html, /2 products are in this category\. They are kept/);
  const r = await a.submit(`/admin/categories/${games}/edit`, `/admin/categories/${games}/delete`, {});
  assert.equal(r.status, 302);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM categories WHERE id = ?').get(games).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n, 3); // no product was deleted
  assert.deepEqual([catOf(a1), catOf(a2), catOf(b1)], [null, null, other]);
  assert.match((await a.req('/admin/categories')).html, /Category deleted\. 2 products no longer have a category\./);
});

test('only admins can manage categories', async () => {
  reset();
  const id = cat('Locked');
  const C = browser();
  await C.submit('/login', null, { email: 'cust@shop.com', password: pw });
  const token = C.csrf((await C.req('/shop')).html);
  for (const p of ['/admin/categories', `/admin/categories/${id}/edit`]) {
    assert.equal((await C.req(p)).status, 403, p);
    assert.equal((await browser().req(p)).location, '/login', p);
  }
  for (const [p, f] of [['/admin/categories', { name: 'Hack' }], [`/admin/categories/${id}`, { name: 'Hacked' }], [`/admin/categories/${id}/delete`, {}]]) {
    assert.equal((await C.req(p, { method: 'POST', form: { _csrf: token, ...f } })).status, 403, p);
  }
  assert.deepEqual(db.prepare('SELECT name FROM categories').all().map((r) => r.name), ['Locked']);
});

test('the product form has a category menu; products save, change and clear their category', async () => {
  reset();
  const games = cat('Games', 'ហ្គេម'); const tools = cat('AI Tools');
  const a = await admin();
  const form = (await a.req('/admin/products/new')).html;
  assert.match(form, /<select id="category_id" name="category_id">/);
  assert.match(form, /<option value="">No category<\/option>/);
  assert.match(form, new RegExp(`<option value="${games}">Games</option>`));
  assert.match(form, new RegExp(`<option value="${tools}">AI Tools</option>`));

  await a.submit('/admin/products/new', '/admin/products', { name: 'Gemini', price: '5', stock: '3', type: 'physical', category_id: String(tools) });
  const id = db.prepare("SELECT id FROM products WHERE name = 'Gemini'").get().id;
  assert.equal(catOf(id), tools);
  assert.match((await a.req(`/admin/products/${id}/edit`)).html, new RegExp(`<option value="${tools}" selected>AI Tools</option>`));

  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Gemini', price: '5', category_id: String(games) });
  assert.equal(catOf(id), games);
  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Gemini', price: '5' }); // the form sent no category at all
  assert.equal(catOf(id), games); // so it is left as it was
  await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Gemini', price: '5', category_id: '' }); // "No category"
  assert.equal(catOf(id), null);

  // a made-up category is refused and nothing is saved
  const bad = await a.submit(`/admin/products/${id}/edit`, `/admin/products/${id}`, { name: 'Renamed', price: '5', category_id: '9999' });
  assert.equal(bad.status, 400);
  assert.match(bad.html, /Please choose a valid category\./);
  const worse = await a.submit('/admin/products/new', '/admin/products', { name: 'Nope', price: '1', stock: '1', category_id: "1; DROP TABLE products" });
  assert.equal(worse.status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Nope'").get().n, 0);
  assert.equal(db.prepare('SELECT name FROM products WHERE id = ?').get(id).name, 'Gemini');
});

test('a shop with no categories invites you to make one from the product form', async () => {
  reset();
  const a = await admin();
  assert.match((await a.req('/admin/products/new')).html, /Create your first category/);
  cat('Now There');
  assert.doesNotMatch((await a.req('/admin/products/new')).html, /Create your first category/);
});

test('the Products list shows each product\'s category, in the visitor\'s language', async () => {
  reset();
  const games = cat('Games', 'ហ្គេម');
  prod('Diamonds', { category: games }); prod('Loose Mug');
  const en = (await (await admin()).req('/admin/products')).html;
  assert.match(en, /<th>Category<\/th>/);
  assert.match(en, /<td>Games<\/td>/);
  assert.match(en, /<td><span class="muted-sm">—<\/span><\/td>/);
  assert.match((await (await admin('km')).req('/admin/products')).html, /<td>ហ្គេម<\/td>/);
  assert.match(en, /href="\/admin\/categories">Categories<\/a>/);
});

test('shop: category chips appear, filter the products, and keep the search word', async () => {
  reset();
  const games = cat('Games'); const streaming = cat('Streaming'); cat('Empty Category');
  prod('Diamonds', { category: games }); prod('Netflix', { category: streaming }); prod('Spotify', { category: streaming });
  const html = (await browser().req('/shop')).html;
  assert.deepEqual(chips(html), [['All', '/shop'], ['Games', `/shop?category=${games}`], ['Streaming', `/shop?category=${streaming}`]]); // no chip for a category with no products
  assert.doesNotMatch(html, /Filter by type/); // categories replace the type chips

  const g = (await browser().req(`/shop?category=${games}`)).html;
  assert.match(g, /Diamonds/);
  assert.doesNotMatch(g, /Netflix|Spotify/);
  assert.match(g, /<a class="chip on" href="\/shop\?category=\d+" aria-current="true">Games<\/a>/);

  const both = (await browser().req(`/shop?category=${streaming}&q=spot`)).html;
  assert.match(both, /Spotify/);
  assert.doesNotMatch(both, /Netflix|Diamonds/);
  assert.ok(chips(both).some(([label, href]) => label === 'All' && href === '/shop?q=spot'));

  assert.match((await browser().req('/shop?category=9999')).html, /Diamonds[\s\S]*Netflix|Netflix[\s\S]*Diamonds/); // unknown category: ignored
  assert.match((await browser().req("/shop?category='%3Bdrop")).html, /Diamonds/);
});

test('shop: hidden products do not create a chip, and one category alone shows no filter', async () => {
  reset();
  const games = cat('Games'); const secret = cat('Secret');
  prod('Visible', { category: games }); prod('Hidden', { category: secret, active: 0 });
  // Games is the only category with a visible product, and every product is in it: nothing to filter
  assert.doesNotMatch((await browser().req('/shop')).html, /Filter by category/);
  // add a product with no category: now "All" vs "Games" is a real choice
  prod('Loose');
  assert.deepEqual(chips((await browser().req('/shop')).html).map((c) => c[0]), ['All', 'Games']);
  assert.doesNotMatch(chips((await browser().req('/shop')).html).join(), /Secret/);
});

test('shop: with no categories the product-type chips still work as before', async () => {
  reset();
  prod('Mug'); prod('Netflix', { type: 'subscription' });
  const html = (await browser().req('/shop')).html;
  assert.match(html, /aria-label="Filter by type"/);
  assert.doesNotMatch(html, /Filter by category/);
});

test('shop: Khmer pages use the Khmer category name; product page links to its category', async () => {
  reset();
  const games = cat('Games', 'ហ្គេម'); const plain = cat('Streaming'); // no Khmer name: falls back to English
  const id = prod('Diamonds', { category: games }); prod('Netflix', { category: plain });
  const km = (await browser('km').req('/shop')).html;
  assert.deepEqual(chips(km).map((c) => c[0]), ['ទាំងអស់', 'ហ្គេម', 'Streaming']);
  assert.match(km, /aria-label="ត្រងតាមក្រុម"/);
  const product = (await browser().req(`/shop/${id}`)).html;
  assert.match(product, new RegExp(`<a class="btn ghost small" href="/shop\\?category=${games}">Games</a>`));
  assert.match((await browser('km').req(`/shop/${id}`)).html, new RegExp(`<a class="btn ghost small" href="/shop\\?category=${games}">ហ្គេម</a>`));
  assert.doesNotMatch((await browser().req(`/shop/${prod('Plain Uncat')}`)).html, /\?category=/); // no category: no link
});

test('category names are escaped everywhere', async () => {
  reset();
  const evil = cat('<img src=x onerror=alert(1)>', '<b>x</b>');
  prod('Thing', { category: evil }); prod('Other');
  const a = await admin();
  for (const p of ['/shop', '/admin/products', '/admin/categories', '/admin/products/new', `/admin/categories/${evil}/edit`, '/admin']) {
    const html = (await a.req(p)).html;
    assert.doesNotMatch(html, /<img src=x|<b>x<\/b>/, p);
  }
  assert.match((await a.req('/admin/categories')).html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('upgrading an older database adds categories and keeps products', () => {
  const { DatabaseSync } = require('node:sqlite');
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-migrate-'));
  const file = path.join(dir, 'old.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, price_cents INTEGER NOT NULL,
      stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
      INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Old', 100, 4, 1);`);
    old.close();
    const upgraded = openDb(file);
    assert.deepEqual({ ...upgraded.prepare('SELECT name, stock, category_id FROM products').get() }, { name: 'Old', stock: 4, category_id: null });
    upgraded.prepare("INSERT INTO categories (name, created_at) VALUES ('New', 1)").run();
    upgraded.prepare('UPDATE products SET category_id = 1').run(); // the new column works
    upgraded.close();
    openDb(file).close(); // running it again is harmless
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
