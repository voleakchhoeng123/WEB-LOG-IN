// Telling the customer (updates in the account, emails) and payment screenshots.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const staff = require('../src/staff');

const pw = 'correct-horse-9';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
let server, base, db, expireUnpaid;
const mails = [];

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, baseUrl: 'http://shop.test', payments: { aba: 'ABA 000 111 222' },
    mailer: { mode: 'gmail', async send(m) { mails.push(m); } }, verifyEmail: false });
  expireUnpaid = built.expireUnpaid;
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  base = `http://127.0.0.1:${server.address().port}`;
  const add = (email, role) => db.prepare('INSERT INTO users (email, name, password_hash, created_at, is_admin, staff_role, permissions) VALUES (?, ?, ?, 1, 1, ?, ?)')
    .run(email, role || 'Boss', bcrypt.hashSync(pw, 4), role, role ? staff.ROLES[role].perms.join(',') : null);
  add('boss@shop.com', null); add('fin@shop.com', 'finance'); add('inv@shop.com', 'inventory');
  db.prepare("UPDATE users SET staff_role = 'custom', permissions = 'products' WHERE email = 'inv@shop.com'").run(); // sees neither orders nor payments
});
after(() => server.close());
beforeEach(() => {
  mails.length = 0;
  db.exec(`DELETE FROM payment_proofs; DELETE FROM notices; DELETE FROM activity_log; DELETE FROM wallet_log; DELETE FROM topup_requests;
    DELETE FROM stock_items; DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM sessions; DELETE FROM users WHERE is_admin = 0;
    UPDATE settings SET value = '0' WHERE key = 'orders.expire_since';`);
});

function browser(lang = 'en') {
  const jar = new Map([['lang', lang]]);
  async function req(p, { method = 'GET', form, multipart } = {}) {
    const res = await fetch(base + p, { method, redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: multipart || (form && new URLSearchParams(form)) });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, location: res.headers.get('location'), headers: res.headers, bytes, html: bytes.toString('utf8') };
  }
  const token = async (p) => (await req(p)).html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const submit = async (getPath, postPath, fields) => req(postPath || getPath, { method: 'POST', form: { _csrf: await token(getPath), ...fields } });
  const upload = async (getPath, postPath, fields, file, name = 'pay.png') => {
    const data = new FormData();
    data.set('_csrf', (await token(getPath)) || '');
    for (const [k, v] of Object.entries(fields)) data.set(k, v);
    if (file) data.set('proof', new Blob([file], { type: 'image/png' }), name);
    return req(postPath, { method: 'POST', multipart: data });
  };
  return { req, submit, upload };
}
const login = async (email) => { const b = browser(); await b.submit('/login', null, { email, password: pw }); return b; };
const buyer = async (lang, email = 'buyer@gmail.com') => { const b = browser(lang); await b.submit('/register', null, { name: 'Dara', email, password: pw, confirm: pw }); return b; };
function codes(n = 5) {
  const id = Number(db.prepare("INSERT INTO products (name, price_cents, stock, is_digital, product_type, delivery_mode, created_at) VALUES ('Code pack', 500, ?, 1, 'link', 'items', ?)").run(n, Date.now()).lastInsertRowid);
  for (let i = 1; i <= n; i++) db.prepare('INSERT INTO stock_items (product_id, value, created_at) VALUES (?, ?, ?)').run(id, `SECRET-CODE-${i}`, Date.now());
  return id;
}
async function buy(b, productId) {
  await b.submit('/shop', '/cart/add', { product_id: String(productId), qty: '1' });
  const r = await b.submit('/checkout', null, { name: 'Dara', phone: '096555111', contact: '@dara', payment: 'aba' });
  return Number(r.location.split('/')[2]);
}
const setStatus = (a, id, status) => a.submit(`/orders/${id}`, `/admin/orders/${id}/status`, { status });
const badge = (html) => html.match(/aria-label="(\d+) new updates"/)?.[1];
const proofRow = () => db.prepare('SELECT * FROM payment_proofs').get();
const age = (id, h) => db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(Date.now() - h * 3600 * 1000, id);

// ---------------------------------------------------------------- telling the customer
test('a paid order shows an update with a badge and sends an email, without the code in either', async () => {
  const b = await buyer(); const oid = await buy(b, codes()); const a = await login('boss@shop.com');
  assert.equal(badge((await b.req('/shop')).html), undefined);
  await setStatus(a, oid, 'paid');
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'buyer@gmail.com');
  assert.match(mails[0].subject, /Order #\d+: your code or link is ready\./);
  assert.ok(mails[0].text.includes(`http://shop.test/orders/${oid}`));
  assert.doesNotMatch(mails[0].text + mails[0].html, /SECRET-CODE/);
  assert.equal(badge((await b.req('/shop')).html), '1');
  assert.match((await b.req('/orders')).html, /class="tag auto">New</);
  const account = (await b.req('/account')).html;
  assert.match(account, /your code or link is ready/); assert.match(account, /class="fresh"/); assert.equal(badge(account), undefined);
  assert.doesNotMatch((await b.req('/account')).html, /class="fresh"/); // seen
  await setStatus(a, oid, 'delivered');
  assert.equal(mails.length, 2);
  await b.req(`/orders/${oid}`); // opening the order counts as seeing it
  assert.equal(badge((await b.req('/shop')).html), undefined);
});

test('the email is written in the customer\'s language, whatever language the admin uses', async () => {
  const b = await buyer('km'); const oid = await buy(b, codes()); const a = await login('boss@shop.com');
  await setStatus(a, oid, 'cancelled');
  assert.match(mails[0].subject, /ត្រូវបានហាងបោះបង់/);
  assert.match((await b.req('/account')).html, /ត្រូវបានហាងបោះបង់/);
});

test('top-up decisions are told to the customer, with the reason when refused; automatic cancels too', async () => {
  const b = await buyer(); const a = await login('boss@shop.com');
  await b.submit('/wallet', '/wallet/topup', { amount: '10', method: 'aba', reference: 'one' });
  await b.submit('/wallet', '/wallet/topup', { amount: '7', method: 'aba', reference: 'two' });
  const [first, second] = db.prepare('SELECT id FROM topup_requests ORDER BY id').all();
  await a.submit('/admin/payments', `/admin/topups/${first.id}/approve`, {});
  await a.submit('/admin/payments', `/admin/topups/${first.id}/approve`, {}); // pressed twice: told once
  await a.submit('/admin/payments', `/admin/topups/${second.id}/reject`, { note: 'No <money> arrived' });
  assert.deepEqual(mails.map((m) => m.subject.slice(0, 20)), ['Your top-up was appr', 'Your top-up request ']);
  assert.match(mails[0].text, /\$10\.50 was added/);
  assert.match(mails[1].text, /Reason: No <money> arrived/); assert.match(mails[1].html, /No &lt;money&gt;/);
  const account = (await b.req('/account')).html;
  assert.match(account, /No &lt;money&gt; arrived/);
  const oid = await buy(b, codes()); age(oid, 30); expireUnpaid();
  assert.match((await b.req('/account')).html, /was cancelled because it was not paid in time/);
});

test('delivery details saved on a paid order say the code is ready; on an unpaid one they say nothing', async () => {
  const b = await buyer(); const oid = await buy(b, codes()); const a = await login('boss@shop.com');
  await a.submit(`/orders/${oid}`, `/admin/orders/${oid}/delivery`, { delivery_info: 'login: x' });
  assert.equal(mails.length, 0);
  db.prepare("UPDATE orders SET status = 'paid', paid_at = 1 WHERE id = ?").run(oid);
  await a.submit(`/orders/${oid}`, `/admin/orders/${oid}/delivery`, { delivery_info: 'login: y' });
  assert.equal(mails.length, 1); assert.doesNotMatch(mails[0].text, /login: y/);
});

// ---------------------------------------------------------------- payment screenshots
test('a customer adds a screenshot to an unpaid order; staff see it and it is not auto-cancelled', async () => {
  const b = await buyer(); const oid = await buy(b, codes());
  assert.match((await b.req(`/orders/${oid}`)).html, /Upload screenshot/);
  const r = await b.upload(`/orders/${oid}`, `/orders/${oid}/proof`, {}, PNG);
  assert.equal(r.location, `/orders/${oid}`);
  const proof = proofRow(); assert.equal(proof.order_id, oid); assert.equal(proof.mime, 'image/png');
  const page = (await b.req(`/orders/${oid}`)).html;
  assert.match(page, new RegExp(`<img src="/proofs/${proof.id}"`)); assert.doesNotMatch(page, /Please pay before /);
  age(oid, 48); assert.equal(expireUnpaid(), 0);
  const a = await login('boss@shop.com');
  assert.match((await a.req(`/orders/${oid}`)).html, /Payment screenshot from the customer/);
  assert.match((await a.req('/admin/orders')).html, /📎 Screenshot/);
  // a second picture replaces the first
  await b.upload(`/orders/${oid}`, `/orders/${oid}/proof`, {}, JPG);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payment_proofs').get().n, 1); assert.equal(proofRow().mime, 'image/jpeg');
});

test('only the owner and permitted staff can open a screenshot', async () => {
  const b = await buyer(); const oid = await buy(b, codes()); await b.upload(`/orders/${oid}`, `/orders/${oid}/proof`, {}, PNG);
  const url = `/proofs/${proofRow().id}`;
  const own = await b.req(url);
  assert.equal(own.status, 200); assert.equal(own.headers.get('content-type'), 'image/png'); assert.match(own.headers.get('cache-control'), /no-store/);
  assert.ok(own.bytes.equals(PNG));
  const other = await buyer('en', 'other@gmail.com');
  assert.equal((await other.req(url)).status, 404);
  assert.equal((await browser().req(url)).status, 302);
  assert.equal((await (await login('boss@shop.com')).req(url)).status, 200);
  assert.equal((await (await login('fin@shop.com')).req(url)).status, 200);
  assert.equal((await (await login('inv@shop.com')).req(url)).status, 404);
  assert.equal((await other.upload(`/shop`, `/orders/${oid}/proof`, {}, PNG)).status, 404); // not their order
});

test('only real pictures, not too big, only with the form token, and only while payment is awaited', async () => {
  const b = await buyer(); const oid = await buy(b, codes());
  await b.upload(`/orders/${oid}`, `/orders/${oid}/proof`, {}, Buffer.from('<svg onload=alert(1)></svg>'));
  assert.equal(proofRow(), undefined);
  await b.upload(`/orders/${oid}`, `/orders/${oid}/proof`, {}, null);
  assert.equal(proofRow(), undefined);
  const big = await b.upload(`/orders/${oid}`, `/orders/${oid}/proof`, {}, Buffer.concat([JPG, Buffer.alloc(5 * 1024 * 1024)]));
  assert.equal(big.status, 413); assert.match(big.html, /smaller than 5 MB/);
  const forged = new FormData(); forged.set('_csrf', 'nope'); forged.set('proof', new Blob([PNG]), 'a.png');
  assert.equal((await b.req(`/orders/${oid}/proof`, { method: 'POST', multipart: forged })).status, 403);
  assert.equal((await browser().req(`/orders/${oid}/proof`, { method: 'POST', multipart: forged })).status, 403);
  db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(oid);
  await b.upload('/shop', `/orders/${oid}/proof`, {}, PNG);
  assert.equal(proofRow(), undefined);
});

test('a screenshot can go with a top-up request or be added afterwards, and shows on the Payments page', async () => {
  const b = await buyer(); const a = await login('boss@shop.com');
  await b.upload('/wallet', '/wallet/topup', { amount: '10', method: 'aba', reference: 'one' }, PNG);
  const first = db.prepare('SELECT id FROM topup_requests').get().id;
  assert.equal(proofRow().topup_id, first);
  await b.upload('/wallet', '/wallet/topup', { amount: '5', method: 'aba', reference: 'two' }, null);
  const second = db.prepare('SELECT MAX(id) AS id FROM topup_requests').get().id;
  await b.upload('/wallet', `/wallet/requests/${second}/proof`, {}, JPG);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payment_proofs').get().n, 2);
  const page = (await a.req('/admin/payments')).html;
  assert.equal(page.match(/href="\/proofs\/\d+"/g).length, 2);
  const bad = await b.upload('/wallet', '/wallet/topup', { amount: '6', method: 'aba', reference: 'bad' }, Buffer.from('not a picture at all'));
  assert.equal(bad.status, 400); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM topup_requests').get().n, 2);
});
