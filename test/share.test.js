// Link previews (Open Graph): what Facebook, Messenger and Telegram show when a shop link is shared.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const pw = 'correct-horse-9';
let server, base, db, notifier;

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, khrRate: 4100, baseUrl: 'https://shop.example.com' });
  ({ notifier } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
});
after(() => { notifier.stop(); server.close(); });

const get = async (p, cookie = 'lang=en') => { const r = await fetch(base + p, { headers: { cookie }, redirect: 'manual' }); return { status: r.status, type: r.headers.get('content-type'), html: await r.text() }; };
const og = (html, prop) => html.match(new RegExp(`<meta property="${prop}" content="([^"]*)">`))?.[1];
const product = (fields) => Number(db.prepare(`INSERT INTO products (name, description, price_cents, stock, image_url, photo_at, sale_price_cents, sale_ends_at, active, created_at)
  VALUES (@name, @description, @price, @stock, @image_url, @photo_at, @sale, @ends, 1, 1)`).run({ description: '', stock: 5, image_url: null, photo_at: null, sale: null, ends: null, ...fields }).lastInsertRowid);

test('the home page and shop pages share the shop picture and tagline', async () => {
  const { html } = await get('/');
  assert.equal(og(html, 'og:site_name'), 'SELLING KH');
  assert.equal(og(html, 'og:title'), 'SELLING KH · Digital products, delivered fast.');
  assert.equal(og(html, 'og:url'), 'https://shop.example.com/');
  assert.equal(og(html, 'og:image'), 'https://shop.example.com/og.png');
  assert.equal(og(html, 'og:image:width'), '1200'); assert.equal(og(html, 'og:image:height'), '630');
  assert.match(og(html, 'og:description'), /^Game top-ups, gift cards/);
  assert.match(html, /<meta name="description" content="Game top-ups/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
  const shop = await get('/shop?q=x');
  assert.equal(og(shop.html, 'og:title'), 'Shop · SELLING KH');
  assert.equal(og(shop.html, 'og:url'), 'https://shop.example.com/shop'); // no search words in the shared link
  // The picture itself is served.
  const img = await fetch(`${base}/og.png`);
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
  // In Khmer the text is Khmer.
  const km = await get('/', 'lang=km');
  assert.equal(og(km.html, 'og:locale'), 'km_KH');
  assert.doesNotMatch(og(km.html, 'og:description'), /Game top-ups/);
});

test('a product shares its own photo, price and description, safely escaped', async () => {
  const id = product({ name: 'Netflix "Premium" <1 month>', description: 'Watch   on\nany device. '.repeat(30), price: 450, photo_at: 1234 });
  const { html } = await get(`/shop/${id}`);
  assert.equal(og(html, 'og:type'), 'product');
  assert.equal(og(html, 'og:title'), 'Netflix &quot;Premium&quot; &lt;1 month&gt; · $4.50');
  assert.equal(og(html, 'og:image'), `https://shop.example.com/photos/${id}?v=1234`);
  assert.equal(og(html, 'og:image:width'), undefined); // size unknown for a product photo
  assert.equal(og(html, 'product:price:amount'), '4.50'); assert.equal(og(html, 'product:price:currency'), 'USD');
  const d = og(html, 'og:description');
  assert.ok(d.startsWith('Watch on any device.') && d.endsWith('…') && d.length <= 200, d);
  assert.doesNotMatch(html, /<1 month>/); // never raw in the page head
  // A flash sale shows the sale price; a sold-out product says so; a linked https picture is used as it is.
  const sale = product({ name: 'Canva', price: 900, sale: 700, ends: Date.now() + 3600000, stock: 0, image_url: 'https://img.example.com/c.png' });
  const s = (await get(`/shop/${sale}`)).html;
  assert.equal(og(s, 'og:title'), 'Canva · $7.00'); assert.equal(og(s, 'product:price:amount'), '7.00');
  assert.equal(og(s, 'og:description'), 'Out of stock');
  assert.equal(og(s, 'og:image'), 'https://img.example.com/c.png');
  // No photo and no description: the shop picture and tagline.
  const plain = (await get(`/shop/${product({ name: 'Plain', price: 100 })}`)).html;
  assert.equal(og(plain, 'og:image'), 'https://shop.example.com/og.png');
  assert.match(og(plain, 'og:description'), /^Game top-ups/);
});

test('admin pages have no link preview tags', async () => {
  // A plain-http server, so the sign-in cookie works (with an https address it is only sent over https).
  const db2 = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db: db2, rateLimit: false, khrRate: 4100 });
  const sv = await new Promise((r) => { const x = built.app.listen(0, '127.0.0.1', () => r(x)); });
  const b2 = `http://127.0.0.1:${sv.address().port}`;
  try {
    db2.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
    const jar = new Map([['lang', 'en']]);
    const go = async (p, form) => {
      const r = await fetch(b2 + p, { method: form ? 'POST' : 'GET', redirect: 'manual', headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) }, body: form ? new URLSearchParams(form) : undefined });
      for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
      return { status: r.status, html: await r.text() };
    };
    const page = await go('/login');
    await go('/login', { _csrf: page.html.match(/name="_csrf" value="([^"]+)"/)[1], email: 'boss@shop.com', password: pw });
    const { html, status } = await go('/admin/products');
    assert.equal(status, 200);
    assert.doesNotMatch(html, /og:title|name="description"/);
  } finally { built.notifier.stop(); sv.close(); }
});
