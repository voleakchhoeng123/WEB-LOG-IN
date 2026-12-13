// Page chrome: brand name, bottom menu, light/dark button.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db;
before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = async (p, cookie = '') => {
  const res = await fetch(base + p, { redirect: 'manual', headers: { cookie } });
  return { status: res.status, html: await res.text(), type: res.headers.get('content-type') };
};
const menu = (html) => html.match(/<nav class="bottom"[\s\S]*?<\/nav>/)?.[0] || '';
const labels = (html) => [...menu(html).matchAll(/<span>([^<]+)<\/span>\s*<\/a>/g)].map((m) => m[1]);

async function loginAs(email, password, door = '/login') {
  const jar = new Map();
  const call = async (p, o = {}) => {
    const res = await fetch(base + p, { redirect: 'manual', ...o, headers: { ...(o.headers || {}), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return res;
  };
  const page = await (await call(door)).text();
  await call(door, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: page.match(/name="_csrf" value="([^"]+)"/)[1], email, password }) });
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

test('the site is called SELLING KH and shows the logo; "Web Login" is gone', async () => {
  const { html } = await get('/');
  assert.match(html, /<title>[^<]*· SELLING KH<\/title>/);
  assert.match(html, /<a class="brand" href="\/"><img class="brand-logo" src="\/logo-sm\.png"[^>]*alt="SELLING KH"><\/a>/);
  assert.match(html, /<link rel="icon" href="\/favicon\.png"/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
  assert.doesNotMatch(html, /Web Login/);
  assert.match((await get('/login')).html, /<img class="auth-logo" src="\/logo\.png"/);
});

test('logo and icon files are served as images', async () => {
  for (const f of ['logo.png', 'logo-sm.png', 'favicon.png', 'apple-touch-icon.png']) {
    const res = await fetch(`${base}/${f}`);
    assert.equal(res.status, 200, f);
    assert.equal(res.headers.get('content-type'), 'image/png', f);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG', `${f} is a real PNG`);
  }
});

test('guests get a bottom menu: Home, Shop, Cart, Log in', async () => {
  const { html } = await get('/shop');
  assert.deepEqual(labels(html), ['Home', 'Shop', 'Cart', 'Log in']);
  assert.match(menu(html), /<a href="\/shop" aria-current="page">/);
  assert.doesNotMatch(menu(html), /href="\/"[^>]*aria-current/);
  assert.doesNotMatch(menu(html), /Admin/);
});

test('the current page is highlighted for each section', async () => {
  const on = (html) => menu(html).match(/<a href="([^"]+)" aria-current="page">/)?.[1];
  assert.equal(on((await get('/')).html), '/');
  assert.equal(on((await get('/shop?q=x')).html), '/shop');
  assert.equal(on((await get('/cart')).html), '/cart');
  assert.equal(on((await get('/login')).html), '/login');
  assert.equal(on((await get('/register')).html), '/login');
});

test('the cart count shows on the menu', async () => {
  db.prepare('INSERT INTO products (name, price_cents, stock, created_at) VALUES (?, ?, ?, ?)').run('Menu Item', 100, 9, Date.now());
  const page = await fetch(`${base}/shop`);
  const sid = page.headers.getSetCookie()[0].split(';')[0];
  const csrf = (await page.text()).match(/name="_csrf" value="([^"]+)"/)[1];
  await fetch(`${base}/cart/add`, { method: 'POST', redirect: 'manual',
    headers: { cookie: sid, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: csrf, product_id: '1', qty: '3' }) });
  const { html } = await get('/shop', sid);
  assert.match(menu(html), /<span class="count" aria-label="3 items">3<\/span>/);
});

test('customers and admins get different menus', async () => {
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1), ('cust@shop.com', 'Cust', ?, 1, 0)")
    .run(require('bcryptjs').hashSync('correct-horse-9', 4), require('bcryptjs').hashSync('correct-horse-9', 4));
  const cust = await loginAs('cust@shop.com', 'correct-horse-9');
  assert.deepEqual(labels((await get('/', cust)).html), ['Home', 'Shop', 'Cart', 'Orders', 'Account']);
  const boss = await loginAs('boss@shop.com', 'correct-horse-9');
  assert.deepEqual(labels((await get('/', boss)).html), ['Dashboard', 'Orders', 'Products', 'Inventory', 'Customers', 'More']); // no Shop for admins
  assert.match((await get('/admin', boss)).html, /<a href="\/admin" aria-current="page">/);
  assert.match((await get('/admin/products', boss)).html, /<a href="\/admin\/products" aria-current="page">/);
  assert.doesNotMatch(menu((await get('/', cust)).html), /Dashboard|Admin/); // customers never see admin entries
});

test('the menu is translated into Khmer', async () => {
  const { html } = await get('/shop', 'lang=km');
  assert.deepEqual(labels(html), ['ទំព័រដើម', 'ហាង', 'កន្ត្រកទំនិញ', 'ចូលគណនី']);
  assert.match(html, /aria-label="ម៉ឺនុយចម្បង"/);
});

test('light/dark button and its script are on every page', async () => {
  for (const p of ['/', '/shop', '/login']) {
    const { html } = await get(p);
    assert.match(html, /<script src="\/theme\.js"><\/script>/, p); // in <head>, not deferred, so there is no flash
    assert.match(html, /<button type="button" class="theme-toggle"/, p);
  }
  const js = await get('/theme.js');
  assert.equal(js.status, 200);
  assert.match(js.type, /javascript/);
  assert.match(js.html, /localStorage/);
  assert.match(js.html, /prefers-color-scheme: dark/);
});

test('stylesheet supports a manual dark and light choice', async () => {
  const css = (await get('/style.css')).html;
  assert.match(css, /:root\[data-theme="dark"\]/);
  assert.match(css, /:root:not\(\[data-theme="light"\]\)/);
});
