// Two separate jobs: the Dashboard is a read-only SUMMARY; the Products section is where products,
// categories and STOCK are managed.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db, plain, list, low;
const pw = 'correct-horse-9';
before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync(pw, 4));
  const add = (name, type, mode, stock) => Number(db.prepare(
    'INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES (?, 500, ?, ?, ?, ?, ?)')
    .run(name, stock, type === 'physical' ? 0 : 1, type === 'physical' ? null : type, mode, Date.now()).lastInsertRowid);
  plain = add('Plain Mug', 'physical', 'manual', 40);
  list = add('Link Product', 'link', 'items', 0);
  low = add('Nearly Gone', 'subscription', 'manual', 2);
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

const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
// Everything that belongs to the Products section: list, add / edit, categories and the stock pages.
const PRODUCTS_SECTION = (h) => /^\/admin\/(products|categories)(\/|$)/.test(h);
const STOCK_PAGES = (h) => /^\/admin\/products\/\d+\/(items|add-stock)$/.test(h);
const menu = (html) => html.match(/<nav class="bottom"[\s\S]*?<\/nav>/)?.[0] || '';
const current = (nav) => [...nav.matchAll(/<a href="([^"]+)" aria-current="page">/g)].map((m) => m[1]);

test('the Dashboard is a read-only summary: it links to nothing in the Products section', async () => {
  const a = await admin();
  const dash = (await a.req('/admin')).html;
  const body = hrefs(dash.replace(menu(dash), ''));
  assert.deepEqual(body.filter(PRODUCTS_SECTION), [], 'dashboard body links into the Products section');
  assert.ok(body.some((h) => h === '/admin/orders')); // it may lead to orders
  assert.doesNotMatch(dash, /<input[^>]*name="(?!_csrf)|add-stock|Add stock<\/a>|Add product|Edit product/);
  // the Dashboard has no forms at all (Log out lives in More)
  assert.equal((dash.match(/<form/g) || []).length, 0);
});

test('low-stock rows on the Dashboard are plain text with a pointer to the Products menu', async () => {
  const a = await admin();
  const dash = (await a.req('/admin')).html;
  const section = dash.slice(dash.indexOf('<h2>Needs attention</h2>'));
  assert.match(section, /Nearly Gone/);
  assert.match(section, /Add stock to these in the Products menu\./);
  assert.doesNotMatch(section.slice(0, section.indexOf('</section>')), new RegExp(`/admin/products/${low}`));
});

test('the Products section has everything for products and stock', async () => {
  const a = await admin();
  const html = (await a.req('/admin/products')).html;
  const body = hrefs(html.replace(menu(html), ''));
  for (const [href, what] of [
    ['/admin/products/new', 'Add product'], ['/admin/categories', 'Categories'],
    [`/admin/products/${plain}/edit`, 'Edit'], [`/admin/products/${plain}/add-stock`, 'Add stock (number product)'],
    [`/admin/products/${list}/items`, 'Add stock (list product)'], [`/admin/products/${low}/add-stock`, 'Add stock (low product)'],
  ]) assert.ok(body.includes(href), `Products list should link to ${what}: ${href}`);
  assert.deepEqual(current(menu(html)), ['/admin/products']);
});

test('stock pages belong to Products: tab, menu and back link all point there, and nothing points to the Dashboard body', async () => {
  const a = await admin();
  for (const [path, label] of [[`/admin/products/${plain}/add-stock`, 'number product'], [`/admin/products/${list}/items`, 'list product']]) {
    const html = (await a.req(path)).html;
    assert.deepEqual(current(menu(html)), ['/admin/products'], `${label}: Products menu entry is current`);
    assert.match(html, /<a class="btn ghost small" href="\/admin\/products">← Products<\/a>/);
    assert.doesNotMatch(html, /admin#inventory/);
  }
});

test('stock cannot be edited from the edit-product form, and the stock pages have no product fields', async () => {
  const a = await admin();
  const before = db.prepare('SELECT stock FROM products WHERE id = ?').get(plain).stock;
  await a.submit(`/admin/products/${plain}/edit`, `/admin/products/${plain}`, { name: 'Plain Mug', price: '5', type: 'physical', stock: '9999', active: '1' });
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(plain).stock, before);
  const html = (await a.req(`/admin/products/${plain}/add-stock`)).html;
  assert.doesNotMatch(html, /name="name"|name="price"|name="type"|name="active"/);
  const items = (await a.req(`/admin/products/${list}/items`)).html;
  assert.doesNotMatch(items, /name="name"|name="price"|name="type"|name="active"/);
});

test('creating a product ends in the Products list, for every kind of product', async () => {
  const a = await admin();
  const make = (fields) => a.submit('/admin/products/new', '/admin/products', { price: '2', active: '1', ...fields });
  for (const f of [
    { name: 'New Physical', type: 'physical', stock: '3' },
    { name: 'New Manual Digital', type: 'subscription', delivery: 'manual', stock: '3' },
    { name: 'New List Empty', type: 'link', delivery: 'items' },
    { name: 'New List Full', type: 'link', delivery: 'items', items: 'a\nb' },
  ]) {
    const r = await make(f);
    assert.equal(r.status, 302, f.name);
    assert.equal(r.location, '/admin/products', f.name);
  }
});

test('the admin menu highlights the right section everywhere', async () => {
  const a = await admin();
  const cases = [['/admin', '/admin'], ['/admin/orders', '/admin/orders'], ['/admin/products', '/admin/products'],
    ['/admin/products/new', '/admin/products'], [`/admin/products/${plain}/edit`, '/admin/products'],
    [`/admin/products/${plain}/add-stock`, '/admin/products'], [`/admin/products/${list}/items`, '/admin/products'],
    ['/admin/categories', '/admin/products']];
  for (const [path, expected] of cases) {
    assert.deepEqual(current(menu((await a.req(path)).html)), [expected], path);
  }
});

test('the bottom menu is the only admin navigation: there is no bar across the top', async () => {
  const fs = require('node:fs'); const path = require('node:path');
  const a = await admin();
  const pages = {
    '/admin': /A summary of your shop\. To make changes, use Orders or Products\./,
    '/admin/orders': /Look after customer orders: payment, delivery and status\./,
    '/admin/products': /Add and edit products, add stock, and manage categories\./,
  };
  for (const [path_, sub] of Object.entries(pages)) {
    const html = (await a.req(path_)).html;
    assert.doesNotMatch(html, /<nav class="tabs"|aria-label="Admin"/, `${path_}: no top tab bar`);
    const hrefsInMenu = hrefs(menu(html));
    assert.deepEqual(hrefsInMenu, ['/admin', '/admin/orders', '/admin/products', '/admin/inventory', '/admin/customers', '/admin/more'], `${path_}: the admin menu is Dashboard, Orders, Products, Inventory, Customers, More`);
    const title = html.indexOf('<h1>');
    assert.ok(title >= 0 && html.indexOf('<p class="page-sub">') > title, `${path_}: title then description`);
    assert.match(html, sub, path_);
  }
  // every other admin page has no tab bar either
  const id = db.prepare('SELECT id FROM products LIMIT 1').get().id;
  for (const p_ of ['/admin/products/new', `/admin/products/${id}/edit`, `/admin/products/${id}/add-stock`, '/admin/categories']) {
    assert.doesNotMatch((await a.req(p_)).html, /<nav class="tabs"/, p_);
  }
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  assert.doesNotMatch(css, /nav\.tabs/); // and its styling is gone too
  // the descriptions are translated
  const kh = (await (await admin('km')).req('/admin')).html;
  assert.match(kh, /<p class="page-sub">សេចក្តីសង្ខេបនៃហាងរបស់អ្នក/);
});
