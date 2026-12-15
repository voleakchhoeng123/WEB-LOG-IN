// Filters on the admin Products list: search, category, type, stock, status, delivery.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db, A, G, S;
const pw = 'correct-horse-9';

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('cust@shop.com', 'Cust', ?, 1, 0)").run(bcrypt.hashSync(pw, 4));
  fill();
});
after(() => server.close());

function fill() {
  db.exec('DELETE FROM products; DELETE FROM categories');
  const cat = (name, km = null) => Number(db.prepare('INSERT INTO categories (name, name_km, created_at) VALUES (?, ?, ?)').run(name, km, Date.now()).lastInsertRowid);
  G = cat('Games', 'ហ្គេម'); S = cat('Streaming');
  const add = (name, o) => db.prepare(`INSERT INTO products (name, name_km, price_cents, stock, active, is_digital, product_type, delivery_mode, category_id, created_at)
    VALUES (?, ?, 100, ?, ?, ?, ?, ?, ?, ?)`).run(name, o.km ?? null, o.stock, o.active ?? 1, o.type === 'physical' ? 0 : 1,
    o.type === 'physical' ? null : o.type, o.mode ?? 'manual', o.cat ?? null, Date.now());
  add('Diamonds 100', { type: 'topup', stock: 500, cat: G });
  add('Coins', { type: 'topup', stock: 3, cat: G });
  add('Netflix', { type: 'subscription', stock: 0, cat: S });
  add('Spotify', { type: 'subscription', stock: 40, cat: S });
  add('Gemini Link', { type: 'link', stock: 2, mode: 'items' });
  add('Retired Mug', { type: 'physical', stock: 9, active: 0 });
  add('Krama', { type: 'physical', stock: 25, km: 'ក្រមា' });
  add('Discount_100%', { type: 'physical', stock: 7 });
  add('Discount 100 off', { type: 'physical', stock: 8 });
}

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
const ALL = ['Diamonds 100', 'Coins', 'Netflix', 'Spotify', 'Gemini Link', 'Retired Mug', 'Krama', 'Discount_100%', 'Discount 100 off'];

// Names of the products in the table, in the order shown (newest first).
const names = (html) => [...html.matchAll(/<span class="prod-thumb">(?:<img[^>]*>|<span[^>]*>[^<]*<\/span>)<\/span><div>([^<]*?)\s*(?:<span|<div|<\/div>)/g)].map((m) => m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'"));
const list = async (query = '', lang) => names((await (await admin(lang)).req(`/admin/products${query}`)).html);
const sorted = (arr) => [...arr].sort();

test('no filter: every product is listed, the bar is there, and there is nothing to clear', async () => {
  const a = await admin();
  const html = (await a.req('/admin/products')).html;
  assert.deepEqual(sorted(names(html)), sorted(ALL));
  assert.match(html, /<form class="filter-bar" method="get" action="\/admin\/products" role="search" data-autosubmit>/);
  for (const n of ['q', 'category', 'type', 'stock', 'status', 'delivery']) assert.match(html, new RegExp(`name="${n}"`), n);
  assert.doesNotMatch(html, /Clear filters|Showing \d+ of/);
  assert.doesNotMatch(html, /<select[^>]* class="on"/); // nothing is highlighted
});

test('category filter: one category, "No category", and unknown values are ignored', async () => {
  assert.deepEqual(sorted(await list(`?category=${G}`)), sorted(['Diamonds 100', 'Coins']));
  assert.deepEqual(sorted(await list(`?category=${S}`)), sorted(['Netflix', 'Spotify']));
  assert.deepEqual(sorted(await list('?category=none')), sorted(['Gemini Link', 'Retired Mug', 'Krama', 'Discount_100%', 'Discount 100 off']));
  for (const bad of ['9999', 'abc', '-1', '1.5', '', '%20', '0', 'None']) assert.deepEqual(sorted(await list(`?category=${encodeURIComponent(bad)}`)), sorted(ALL), `category=${bad}`);
});

test('type filter', async () => {
  assert.deepEqual(sorted(await list('?type=topup')), sorted(['Diamonds 100', 'Coins']));
  assert.deepEqual(sorted(await list('?type=subscription')), sorted(['Netflix', 'Spotify']));
  assert.deepEqual(sorted(await list('?type=link')), ['Gemini Link']);
  assert.deepEqual(sorted(await list('?type=physical')), sorted(['Retired Mug', 'Krama', 'Discount_100%', 'Discount 100 off']));
  assert.deepEqual(await list('?type=course'), []); // a real type with no products: an empty list, not everything
  assert.deepEqual(sorted(await list('?type=spaceship')), sorted(ALL)); // not a type: ignored
});

test('stock filter: out, low, low or out, well stocked', async () => {
  assert.deepEqual(await list('?stock=out'), ['Netflix']);
  assert.deepEqual(sorted(await list('?stock=low')), sorted(['Coins', 'Gemini Link']));
  assert.deepEqual(sorted(await list('?stock=attention')), sorted(['Netflix', 'Coins', 'Gemini Link']));
  assert.deepEqual(sorted(await list('?stock=ok')), sorted(['Diamonds 100', 'Spotify', 'Retired Mug', 'Krama', 'Discount_100%', 'Discount 100 off']));
  // the edges: 0 is out, 1 and 5 are low, 6 is well stocked
  db.prepare("UPDATE products SET stock = 5 WHERE name = 'Krama'").run();
  db.prepare("UPDATE products SET stock = 6 WHERE name = 'Coins'").run();
  assert.ok((await list('?stock=low')).includes('Krama'));
  assert.ok(!(await list('?stock=low')).includes('Coins'));
  assert.ok((await list('?stock=ok')).includes('Coins'));
  db.prepare("UPDATE products SET stock = 25 WHERE name = 'Krama'").run();
  db.prepare("UPDATE products SET stock = 3 WHERE name = 'Coins'").run();
});

test('status filter: visible and hidden', async () => {
  assert.deepEqual(await list('?status=hidden'), ['Retired Mug']);
  assert.equal((await list('?status=visible')).length, ALL.length - 1);
  assert.ok(!(await list('?status=visible')).includes('Retired Mug'));
});

test('delivery filter: automatic (list) and manual', async () => {
  assert.deepEqual(await list('?delivery=items'), ['Gemini Link']);
  assert.deepEqual(sorted(await list('?delivery=manual')), sorted(ALL.filter((n) => n !== 'Gemini Link')));
});

test('filters combine: every one must match', async () => {
  assert.deepEqual(await list(`?category=${S}&stock=out`), ['Netflix']);
  assert.deepEqual(await list('?type=physical&status=hidden'), ['Retired Mug']);
  assert.deepEqual(await list(`?category=${G}&type=topup&stock=low`), ['Coins']);
  assert.deepEqual(await list(`?category=${G}&q=coin`), ['Coins']);
  assert.deepEqual(await list('?category=none&type=link&delivery=items&stock=low&status=visible'), ['Gemini Link']);
  assert.deepEqual(await list(`?category=${G}&type=subscription`), []); // nothing is both
});

test('search: name, Khmer name, any case, and extra spaces', async () => {
  assert.deepEqual(await list('?q=diamonds'), ['Diamonds 100']);
  assert.deepEqual(await list('?q=DIAMONDS'), ['Diamonds 100']);
  assert.deepEqual(await list('?q=' + encodeURIComponent('  netflix  ')), ['Netflix']);
  assert.deepEqual(await list('?q=' + encodeURIComponent('ក្រម')), ['Krama']); // matches the Khmer name
  assert.deepEqual(sorted(await list('?q=discount')), sorted(['Discount_100%', 'Discount 100 off']));
  assert.deepEqual(await list('?q=zzzz'), []);
});

test('search: % and _ are ordinary letters, not wildcards', async () => {
  assert.deepEqual(await list('?q=' + encodeURIComponent('100%')), ['Discount_100%']);  // not "100 followed by anything"
  assert.deepEqual(await list('?q=' + encodeURIComponent('%')), ['Discount_100%']);
  assert.deepEqual(await list('?q=' + encodeURIComponent('_')), ['Discount_100%']);
  assert.deepEqual(await list('?q=' + encodeURIComponent('Discount_')), ['Discount_100%']); // _ would also match the space
  assert.deepEqual(await list('?q=' + encodeURIComponent('\\')), []);
});

test('the chosen filters stay selected on the page, with a count and a way to clear', async () => {
  const a = await admin();
  const html = (await a.req(`/admin/products?category=${G}&stock=attention&status=visible&q=co`)).html;
  assert.match(html, new RegExp(`<option value="${G}" selected>Games</option>`));
  assert.match(html, /<option value="attention" selected>Low or out<\/option>/);
  assert.match(html, /<option value="visible" selected>Visible<\/option>/);
  assert.match(html, /<input id="f-q" type="search" name="q" value="co"/);
  assert.match(html, /<select id="f-category" name="category" class="on">/);   // a used menu is highlighted
  assert.doesNotMatch(html, /<select id="f-type" name="type" class="on">/);       // an unused one is not
  assert.match(html, /<a class="btn ghost small" href="\/admin\/products">Clear filters<\/a>/);
  assert.match(html, /Showing 1 of 9 products/);
  assert.deepEqual(names(html), ['Coins']);
});

test('no match: a friendly message and a way back; the Add / Edit links still work on the filtered list', async () => {
  const a = await admin();
  const none = (await a.req('/admin/products?q=zzzz')).html;
  assert.match(none, /No products match your filters\./);
  assert.match(none, /Showing 0 of 9 products/);
  assert.doesNotMatch(none, /<table>/);
  assert.match(none, /<a class="btn ghost" href="\/admin\/products">Clear filters<\/a>/);
  assert.match(none, /Add product/); // adding is not blocked by a filter

  const some = (await a.req(`/admin/products?category=${G}`)).html;
  const id = db.prepare("SELECT id FROM products WHERE name = 'Coins'").get().id;
  assert.match(some, new RegExp(`href="/admin/products/${id}/edit">Edit</a>`));
  assert.match(some, new RegExp(`href="/admin/products/${id}/add-stock">Add stock</a>`));
});

test('hostile values in the address are ignored and never reach the database', async () => {
  const bad = [
    '?category=1%20OR%201%3D1', '?category=1;DROP%20TABLE%20products', "?type=physical'%20OR%20'1'%3D'1", '?stock=out;DROP%20TABLE%20products',
    '?stock=constructor', '?status=__proto__', '?delivery=toString', '?stock[]=out', '?type[]=physical&type[]=topup',
    "?q=' OR 1=1 --", '?q=%27%29%3B%20DROP%20TABLE%20products%3B--', '?__proto__[stock]=out', '?hasOwnProperty=1',
  ];
  for (const query of bad) {
    const out = await list(query.replace(/ /g, '%20'));
    // either everything (the junk was ignored) or nothing (it was read as a search word): never a crash or a leak
    assert.ok(out.length === ALL.length || out.length === 0, `${query} -> ${out.length}`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n, ALL.length); // the table is intact
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM categories').get().n, 2);
});

test('what you type is escaped when shown back', async () => {
  const a = await admin();
  const html = (await a.req('/admin/products?q=' + encodeURIComponent('"><script>alert(1)</script>'))).html;
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /value="&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
  db.prepare("UPDATE categories SET name = '<b>Bold</b>' WHERE id = ?").run(S);
  const cats = (await a.req('/admin/products')).html;
  assert.doesNotMatch(cats, /<b>Bold<\/b>/);
  assert.match(cats, /&lt;b&gt;Bold&lt;\/b&gt;/);
  db.prepare("UPDATE categories SET name = 'Streaming' WHERE id = ?").run(S);
});

test('very long search text is cut to 80 characters in the search box', async () => {
  const a = await admin();
  const html = (await a.req('/admin/products?q=' + 'a'.repeat(500))).html;
  const value = html.match(/<input id="f-q" type="search" name="q" value="([^"]*)"/)[1];
  assert.equal(value.length, 80);
  assert.match(value, /^a+$/);
  assert.equal((await a.req('/admin/products?q=' + 'a'.repeat(500))).status, 200);
});

test('with no products at all there is no filter bar', async () => {
  const keep = db.prepare('SELECT * FROM products').all();
  db.exec('DELETE FROM products');
  const html = (await (await admin()).req('/admin/products?q=x')).html;
  assert.match(html, /No products yet\./);
  assert.doesNotMatch(html, /filter-bar|No products match/);
  fill(); // put the sample data back
  assert.equal(keep.length, ALL.length);
});

test('the filter bar is in Khmer, with Khmer category names', async () => {
  const html = (await (await admin('km')).req('/admin/products?stock=out')).html;
  for (const text of ['ក្រុមទាំងអស់', 'ប្រភេទទាំងអស់', 'ស្ថានភាពទាំងអស់', 'ការដឹកជញ្ជូនណាក៏បាន', 'សម្អាតតម្រង', 'កំពុងបង្ហាញ 1 ក្នុងចំណោមផលិតផល 9']) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, new RegExp(`<option value="${G}">ហ្គេម</option>`)); // Khmer category name
  assert.match(html, /<option value="out" selected>អស់ពីស្តុក<\/option>/);
  assert.match(html, /placeholder="ស្វែងរកផលិតផល"/);
});

test('only admins can use the list (and its filters)', async () => {
  const c = browser();
  await c.submit('/login', null, { email: 'cust@shop.com', password: pw });
  assert.equal((await c.req('/admin/products?stock=out')).status, 403);
  assert.equal((await browser().req('/admin/products?stock=out')).location, '/login');
});

test('the filters apply as soon as a menu changes (a small script; the Filter button still works without it)', async () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.ok(js.includes("form[data-autosubmit]"));
  assert.ok(js.includes('requestSubmit'));
  assert.ok(js.includes('el.disabled = true')); // empty fields are left out of the address
  const html = (await (await admin()).req('/admin/products')).html;
  assert.match(html, /<button class="btn small">Filter<\/button>/); // works with scripts off
  assert.match(html, /<div class="filter-actions">\s*<button class="btn small">Filter<\/button>/);
  assert.match(html, /<script src="\/app\.js\?v=[0-9a-f]{10}" defer><\/script>/);
});
