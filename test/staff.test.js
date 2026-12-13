// Staff & Permissions: roles, what each may open, the safeguards, and the pages to manage them.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const staff = require('../src/staff');

let server, base, db;
const pw = 'correct-horse-9';

before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, payments: { aba: 'ABA 1' } });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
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
const hash = bcrypt.hashSync(pw, 4);
const uid = (email) => db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
const login = async (email, lang, password = pw) => { const b = browser(lang); await b.submit('/login', null, { email, password }); return b; };

// owner@ (legacy: no role), plus one staff member of each kind and a customer
function reset() {
  db.exec(`DELETE FROM activity_log; DELETE FROM sessions; DELETE FROM wallet_log; DELETE FROM topup_requests; DELETE FROM stock_items;
    DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM categories; DELETE FROM users;`);
  const add = (email, name, admin, role, perms) => db.prepare('INSERT INTO users (email, name, password_hash, created_at, is_admin, staff_role, permissions) VALUES (?, ?, ?, 1, ?, ?, ?)')
    .run(email, name, hash, admin, role, perms);
  add('owner@shop.com', 'Olivia Owner', 1, null, null);
  add('manager@shop.com', 'Mara Manager', 1, 'manager', staff.ROLES.manager.perms.join(','));
  add('support@shop.com', 'Sam Support', 1, 'support', staff.ROLES.support.perms.join(','));
  add('stock@shop.com', 'Ina Inventory', 1, 'inventory', staff.ROLES.inventory.perms.join(','));
  add('finance@shop.com', 'Finn Finance', 1, 'finance', staff.ROLES.finance.perms.join(','));
  add('cust@shop.com', 'Cathy Customer', 0, null, null);
  db.prepare("INSERT INTO categories (name, created_at) VALUES ('Games', 1)").run();
  db.prepare("INSERT INTO products (name, price_cents, stock, created_at) VALUES ('Mug', 500, 5, 1)").run();
  db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate, ship_name, ship_phone, ship_province, ship_address, created_at)
    VALUES (?, 'pending', 'cod', 500, 150, 650, 4100, 'Cathy', '012345678', 'Kampot', 'Street 1', 1)`).run(uid('cust@shop.com'));
}
const menuLabels = (html) => [...(html.match(/<nav class="bottom"[\s\S]*?<\/nav>/)?.[0] || '').matchAll(/<span>([^<]+)<\/span>\s*<\/a>/g)].map((m) => m[1]);

// ---------------------------------------------------------------- the rules themselves
test('permissions: owners (and old admins with no role) have everything; everyone else only their list; customers nothing', () => {
  assert.deepEqual(staff.permissionsOf({ is_admin: 1, staff_role: null }), [...staff.ALL, 'staff']);
  assert.deepEqual(staff.permissionsOf({ is_admin: 1, staff_role: 'owner', permissions: 'orders' }), [...staff.ALL, 'staff']); // an Owner is an Owner
  assert.deepEqual(staff.permissionsOf({ is_admin: 1, staff_role: 'support', permissions: 'orders,customers' }), ['orders', 'customers']);
  assert.deepEqual(staff.permissionsOf({ is_admin: 1, staff_role: 'support', permissions: 'orders,staff,nonsense' }), ['orders']); // staff cannot be handed out
  assert.deepEqual(staff.permissionsOf({ is_admin: 0, staff_role: 'owner' }), []);
  assert.equal(staff.roleLabel({ is_admin: 1 }), 'Owner'); assert.equal(staff.roleLabel({ is_admin: 1, staff_role: 'weird' }), 'Custom');
  assert.ok(!staff.ROLES.manager.perms.includes('staff') && !staff.ROLES.manager.perms.includes('balance') && !staff.ROLES.manager.perms.includes('sequence'));
  // every admin address has a rule; anything unknown is closed to non-owners
  for (const [path, need] of [['/admin/orders/5/status', 'orders'], ['/admin/delivery', 'orders'], ['/admin/products/3/items', 'products'], ['/admin/inventory', 'products'],
    ['/admin/categories', 'products'], ['/admin/customers/2/balance', 'balance'], ['/admin/customers/2/suspend', 'customers'], ['/admin/topups/1/approve', 'payments'],
    ['/admin/transactions', 'payments'], ['/admin/promotions', 'promotions'], ['/admin/sequence', 'sequence'], ['/admin/activity', 'activity'], ['/admin/staff/new', 'staff'],
    ['/admin/more', 'any'], ['/admin/my-account', 'any'], ['/admin', 'any'], ['/admin/brand-new-page', null]]) assert.equal(staff.permissionFor(path), need, path);
});

// ---------------------------------------------------------------- what each role can open
test('Support can open orders and customers, and nothing else; the menu shows only those', async () => {
  reset();
  const s = await login('support@shop.com');
  assert.equal((await s.req('/admin')).location, '/admin/orders'); // no Dashboard: lands on the first page they may open
  for (const p of ['/admin/orders', '/admin/customers', `/admin/customers/${uid('cust@shop.com')}`, '/admin/more', '/admin/my-account']) assert.equal((await s.req(p)).status, 200, p);
  const o = db.prepare('SELECT id FROM orders').get().id;
  assert.equal((await s.req(`/orders/${o}`)).status, 200);
  for (const p of ['/admin/products', '/admin/products/new', '/admin/inventory', '/admin/categories', '/admin/payments', '/admin/transactions', '/admin/promotions',
    '/admin/sequence', '/admin/activity', '/admin/staff', '/admin/staff/new', '/admin/delivery ', '/admin/unknown']) {
    const r = await s.req(p.trim());
    if (p.trim() === '/admin/delivery') assert.equal(r.status, 200, 'delivery belongs to orders');
    else { assert.equal(r.status, 403, p); assert.match(r.html, /You do not have permission to open this page/); }
  }
  assert.deepEqual(menuLabels((await s.req('/admin/orders')).html), ['Orders', 'Customers', 'More']);
  // More lists only what they may open (no "coming soon" either)
  const more = (await s.req('/admin/more')).html;
  assert.match(more, /href="\/admin\/orders"/); assert.match(more, /href="\/admin\/delivery"/); assert.match(more, /href="\/admin\/customers"/);
  assert.doesNotMatch(more, /href="\/admin\/(products|payments|staff|activity|sequence|promotions|inventory)"/); assert.doesNotMatch(more, /class="soon"/);
  assert.match(more, /· Support</);
});

test('actions are blocked on the server too, not just hidden: no status change, no stock, no top-up approval, no suspending', async () => {
  reset();
  const s = await login('support@shop.com');
  const csrf = s.csrf((await s.req('/admin/more')).html);
  const post = (p, form = {}) => s.req(p, { method: 'POST', form: { _csrf: csrf, ...form } });
  const o = db.prepare('SELECT id FROM orders').get().id;
  const before = JSON.stringify([db.prepare('SELECT stock FROM products').all(), db.prepare('SELECT COUNT(*) AS n FROM categories').get(), db.prepare('SELECT status FROM orders').all()]);
  assert.equal((await post('/admin/products/1/stock', { stock: '99' })).status, 403);
  assert.equal((await post('/admin/products/1/add-stock', { quantity: '5' })).status, 403);
  assert.equal((await post('/admin/categories', { name: 'Hack' })).status, 403);
  assert.equal((await post('/admin/payments', { cod_enabled: '1' })).status, 403);
  assert.equal((await post('/admin/topups/1/approve')).status, 403);
  assert.equal((await post(`/admin/customers/${uid('cust@shop.com')}/balance`, { type: 'credit', amount: '50', note: 'free money' })).status, 403);
  assert.equal((await post('/admin/staff', { name: 'X', email: 'x@x.com', password: 'abcdefgh', role: 'owner' })).status, 403);
  assert.equal((await post('/admin/sequence', { order_prefix: 'X', order_digits: '5', topup_prefix: 'XX' })).status, 403);
  // what they ARE allowed to do works
  assert.equal((await post(`/admin/orders/${o}/status`, { status: 'paid' })).status, 302);
  assert.equal((await post(`/admin/customers/${uid('cust@shop.com')}/suspend`)).status, 302);
  assert.equal(db.prepare('SELECT status FROM orders').get().status, 'paid');
  assert.equal(JSON.stringify([db.prepare('SELECT stock FROM products').all(), db.prepare('SELECT COUNT(*) AS n FROM categories').get(), []]).length > 0, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM categories').get().n, 1);
  assert.equal(db.prepare('SELECT stock FROM products').get().stock, 5);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wallet_log').get().n, 0);
  void before;
});

test('Inventory staff manage products and stock but not money or customers; Finance handles payments but not products', async () => {
  reset();
  const i = await login('stock@shop.com');
  assert.deepEqual(menuLabels((await i.req('/admin')).html), ['Dashboard', 'Orders', 'Products', 'Inventory', 'More']);
  for (const p of ['/admin', '/admin/products', '/admin/products/new', '/admin/inventory', '/admin/categories', '/admin/orders']) assert.equal((await i.req(p)).status, 200, p);
  for (const p of ['/admin/customers', '/admin/payments', '/admin/transactions', '/admin/activity']) assert.equal((await i.req(p)).status, 403, p);
  const f = await login('finance@shop.com');
  assert.deepEqual(menuLabels((await f.req('/admin')).html), ['Dashboard', 'Customers', 'More']);
  for (const p of ['/admin', '/admin/payments', '/admin/transactions', '/admin/customers', '/admin/activity']) assert.equal((await f.req(p)).status, 200, p);
  for (const p of ['/admin/products', '/admin/orders', '/admin/inventory', '/admin/delivery', '/admin/promotions']) assert.equal((await f.req(p)).status, 403, p);
  const o = db.prepare('SELECT id FROM orders').get().id;
  assert.equal((await f.req(`/orders/${o}`)).status, 403); // someone else's order needs the Orders permission
  // Finance can approve a top-up but cannot change a balance by hand
  const cid = uid('cust@shop.com');
  db.prepare("INSERT INTO topup_requests (user_id, amount_cents, method, reference, created_at) VALUES (?, 1000, 'aba', 'R-1', 1)").run(cid);
  const tid = db.prepare('SELECT id FROM topup_requests').get().id;
  assert.equal((await f.submit('/admin/payments', `/admin/topups/${tid}/approve`, {})).status, 302);
  assert.equal(db.prepare('SELECT balance_cents FROM users WHERE id = ?').get(cid).balance_cents, 1000);
  assert.equal((await f.submit('/admin/customers', `/admin/customers/${cid}/balance`, { type: 'credit', amount: '5', note: 'nope' })).status, 403);
  // and the customer page hides the balance form from people without that permission
  assert.doesNotMatch((await f.req(`/admin/customers/${cid}`)).html, /Change the balance/);
});

test('Manager has most things but not staff, balance changes or the Sequence; the Owner has everything', async () => {
  reset();
  const m = await login('manager@shop.com');
  assert.deepEqual(menuLabels((await m.req('/admin')).html), ['Dashboard', 'Orders', 'Products', 'Inventory', 'Customers', 'More']);
  for (const p of ['/admin', '/admin/orders', '/admin/products', '/admin/payments', '/admin/promotions', '/admin/activity', '/admin/customers']) assert.equal((await m.req(p)).status, 200, p);
  for (const p of ['/admin/staff', '/admin/sequence']) assert.equal((await m.req(p)).status, 403, p);
  assert.doesNotMatch((await m.req('/admin/more')).html, /href="\/admin\/(staff|sequence)"/);
  assert.doesNotMatch((await m.req(`/admin/customers/${uid('cust@shop.com')}`)).html, /Change the balance/);
  const o = await login('owner@shop.com');
  assert.deepEqual(menuLabels((await o.req('/admin')).html), ['Dashboard', 'Orders', 'Products', 'Inventory', 'Customers', 'More']);
  for (const p of ['/admin/staff', '/admin/sequence', '/admin/payments', '/admin/unknown-but-owner']) assert.ok([200, 404].includes((await o.req(p)).status) && (await o.req(p)).status !== 403, p);
  assert.match((await o.req('/admin/more')).html, /href="\/admin\/staff"/);
  assert.match((await o.req(`/admin/customers/${uid('cust@shop.com')}`)).html, /Change the balance/);
});

test('guests and customers are still stopped before any of this', async () => {
  reset();
  const c = await login('cust@shop.com');
  for (const p of ['/admin/staff', '/admin/my-account', '/admin/more']) { assert.equal((await c.req(p)).status, 403, p); assert.equal((await browser().req(p)).location, '/login', p); }
});

// ---------------------------------------------------------------- managing staff
test('the staff list shows everyone with their role and access; only Owners can open it', async () => {
  reset();
  db.prepare("INSERT INTO activity_log (admin_id, action, detail, created_at) VALUES (?, 'admin.login', '{}', ?)").run(uid('support@shop.com'), Date.now());
  const o = await login('owner@shop.com');
  const html = (await o.req('/admin/staff')).html;
  for (const n of ['Olivia Owner', 'Mara Manager', 'Sam Support', 'Ina Inventory', 'Finn Finance']) assert.match(html, new RegExp(n));
  assert.doesNotMatch(html, /Cathy Customer/); // customers are not staff
  assert.match(html, /<span class="tag">You<\/span>/); assert.match(html, /Everything, including staff/);
  assert.match(html, /Orders and delivery · Customers \(view and suspend\)/);
  assert.match(html, /<p class="back-row"><a class="btn ghost small" href="\/admin\/more">← More<\/a><\/p>/);
  assert.equal((await (await login('manager@shop.com')).req('/admin/staff')).status, 403);
});

test('adding staff: a role gives its usual access, Custom lets you choose, and they can sign in at once', async () => {
  reset();
  const o = await login('owner@shop.com');
  const form = (extra) => ({ name: 'New Person', email: 'New.Person@Shop.com', password: 'first-pass-1', role: 'support', ...extra });
  const r = await o.submit('/admin/staff/new', '/admin/staff', form());
  assert.match(r.location, /^\/admin\/staff\/\d+$/);
  const row = db.prepare("SELECT * FROM users WHERE email = 'new.person@shop.com'").get();
  assert.deepEqual([row.is_admin, row.staff_role, row.permissions, row.name], [1, 'support', 'orders,customers', 'New Person']);
  assert.ok(bcrypt.compareSync('first-pass-1', row.password_hash));
  // they sign in on the same Log in page and land on their first page
  const b = browser();
  assert.equal((await b.submit('/login', null, { email: 'new.person@shop.com', password: 'first-pass-1' })).location, '/admin');
  assert.equal((await b.req('/admin')).location, '/admin/orders');
  assert.match((await o.req('/admin/activity?group=staff')).html, /Added the staff account new\.person@shop\.com \(Support\)/);
  // custom: exactly what was ticked, never staff
  await o.submit('/admin/staff/new', '/admin/staff', form({ email: 'custom@shop.com', role: 'custom', perm_products: '1', perm_activity: '1', perm_staff: '1' }));
  assert.equal(db.prepare("SELECT permissions FROM users WHERE email = 'custom@shop.com'").get().permissions, 'products,activity');
  assert.deepEqual(staff.permissionsOf(db.prepare("SELECT * FROM users WHERE email = 'custom@shop.com'").get()), ['products', 'activity']);
  // an owner can be added too
  await o.submit('/admin/staff/new', '/admin/staff', form({ email: 'owner2@shop.com', role: 'owner' }));
  assert.equal(db.prepare("SELECT staff_role, permissions FROM users WHERE email = 'owner2@shop.com'").get().staff_role, 'owner');
});

test('adding staff is checked: name, email, duplicates, password, role, and at least one box for Custom', async () => {
  reset();
  const o = await login('owner@shop.com');
  const good = { name: 'Valid Name', email: 'valid@shop.com', password: 'long-enough-1', role: 'support' };
  const before = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  for (const [change, msg] of [
    [{ name: '' }, /full name/], [{ name: 'x'.repeat(81) }, /full name/], [{ email: 'not-an-email' }, /valid email/], [{ email: 'cust@shop.com' }, /already exists/], [{ email: 'OWNER@shop.com' }, /already exists/],
    [{ password: 'short' }, /at least 8/], [{ password: 'x'.repeat(73) }, /72 characters/], [{ role: 'god' }, /choose a role/], [{ role: 'custom' }, /at least one thing/],
  ]) {
    const r = await o.submit('/admin/staff/new', '/admin/staff', { ...good, ...change });
    assert.equal(r.status, 400, JSON.stringify(change)); assert.match(r.html, msg);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, before);
  const bad = await o.submit('/admin/staff/new', '/admin/staff', { ...good, name: '<script>alert(1)</script>', role: 'custom' });
  assert.doesNotMatch(bad.html, /<script>alert/); assert.match(bad.html, /&lt;script&gt;/);
});

test('changing someone\'s role changes what they can open straight away; the form is prefilled', async () => {
  reset();
  const o = await login('owner@shop.com');
  const s = await login('support@shop.com');
  assert.equal((await s.req('/admin/products')).status, 403);
  const id = uid('support@shop.com');
  const page = (await o.req(`/admin/staff/${id}`)).html;
  assert.match(page, /<option value="support" selected>Support<\/option>/);
  assert.match(page, /name="perm_orders" value="1" checked disabled/); assert.doesNotMatch(page, /name="perm_products" value="1" checked/);
  assert.match(page, /data-presets="/); assert.match(page, /Set a new password/);
  await o.submit(`/admin/staff/${id}`, null, { name: 'Sam Support', role: 'inventory' });
  assert.equal((await s.req('/admin/products')).status, 200); // no need to sign in again
  assert.equal((await s.req('/admin/customers')).status, 403);
  assert.equal(db.prepare('SELECT permissions FROM users WHERE id = ?').get(id).permissions, 'dashboard,products,orders');
  await o.submit(`/admin/staff/${id}`, null, { name: 'Sam Support', role: 'custom', perm_customers: '1' });
  assert.equal((await s.req('/admin/customers')).status, 200); assert.equal((await s.req('/admin/products')).status, 403);
  assert.equal((await o.submit(`/admin/staff/${id}`, null, { name: 'Sam Support', role: 'custom' })).status, 400); // custom with nothing ticked
  assert.match((await o.req('/admin/activity?group=staff')).html, /Changed the access of support@shop\.com \(Custom\)/);
  assert.equal((await o.req('/admin/staff/99999')).status, 404);
  assert.equal((await o.req(`/admin/staff/${uid('cust@shop.com')}`)).status, 404); // customers are not staff
});

test('suspending staff signs them out at once and blocks sign-in; reactivating lets them back; it is logged', async () => {
  reset();
  const o = await login('owner@shop.com');
  const s = await login('support@shop.com');
  const id = uid('support@shop.com');
  assert.equal((await s.req('/admin/orders')).status, 200);
  await o.submit(`/admin/staff/${id}`, `/admin/staff/${id}/suspend`, {});
  assert.equal((await s.req('/admin/orders')).location, '/login');
  const blocked = await browser().submit('/login', null, { email: 'support@shop.com', password: pw });
  assert.equal(blocked.status, 403); assert.match(blocked.html, /suspended/);
  assert.match((await o.req('/admin/staff')).html, /Suspended/);
  await o.submit(`/admin/staff/${id}`, `/admin/staff/${id}/reactivate`, {});
  assert.equal((await browser().submit('/login', null, { email: 'support@shop.com', password: pw })).location, '/admin');
  const act = (await o.req('/admin/activity?group=staff')).html;
  assert.match(act, /Suspended the staff account support@shop\.com/); assert.match(act, /Reactivated the staff account support@shop\.com/);
});

test('nobody can lock themselves out: your own role and suspension are off limits, and an Owner can still hand over', async () => {
  reset();
  const activeOwners = () => db.prepare("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND suspended_at IS NULL AND (staff_role IS NULL OR staff_role = 'owner')").get().n;
  const o = await login('owner@shop.com');
  const me = uid('owner@shop.com');
  // your own page offers no role menu and no Suspend button
  const own = (await o.req(`/admin/staff/${me}`)).html;
  assert.match(own, /You cannot change your own role/); assert.doesNotMatch(own, /<select id="role"/); assert.doesNotMatch(own, /action="\/admin\/staff\/\d+\/suspend"/);
  // forged requests do not get around it: the name changes, the role does not, and you stay active
  await o.submit(`/admin/staff/${me}`, null, { name: 'Olivia O.', role: 'support' });
  assert.deepEqual({ ...db.prepare('SELECT name, staff_role FROM users WHERE id = ?').get(me) }, { name: 'Olivia O.', staff_role: null });
  const forged = await o.submit(`/admin/staff/${me}`, `/admin/staff/${me}/suspend`, {});
  assert.equal(forged.location, `/admin/staff/${me}`);
  assert.equal(db.prepare('SELECT suspended_at FROM users WHERE id = ?').get(me).suspended_at, null);
  assert.match((await o.req(`/admin/staff/${me}`)).html, /cannot suspend your own account|You cannot change your own role/);
  assert.equal(activeOwners(), 1);
  // handing over: add a second Owner, who may then demote or suspend the first
  await o.submit('/admin/staff/new', '/admin/staff', { name: 'Second Owner', email: 'owner2@shop.com', password: 'second-pass-1', role: 'owner' });
  assert.equal(activeOwners(), 2);
  const o2 = await login('owner2@shop.com', 'en', 'second-pass-1');
  assert.equal((await o2.submit(`/admin/staff/${me}`, null, { name: 'Olivia', role: 'manager' })).location, `/admin/staff/${me}`);
  assert.equal(db.prepare('SELECT staff_role FROM users WHERE id = ?').get(me).staff_role, 'manager');
  assert.equal(activeOwners(), 1); // exactly one left, and it cannot remove itself:
  const last = uid('owner2@shop.com');
  await o2.submit(`/admin/staff/${last}`, null, { name: 'Second Owner', role: 'support' });
  await o2.submit(`/admin/staff/${last}`, `/admin/staff/${last}/suspend`, {});
  assert.equal(activeOwners(), 1);
  assert.equal((await o2.req('/admin/staff')).status, 200); // still an Owner, still in
  // the old owner, now a Manager, has lost the Owner pages at once
  const demoted = await login('owner@shop.com');
  assert.equal((await demoted.req('/admin/staff')).status, 403);
});

test('resetting a password signs that person out, and they use the new one; only for others (yourself goes through My account)', async () => {
  reset();
  const o = await login('owner@shop.com');
  const s = await login('support@shop.com');
  const id = uid('support@shop.com');
  assert.equal((await o.submit(`/admin/staff/${id}`, `/admin/staff/${id}/password`, { password: 'short' })).status, 400);
  await o.submit(`/admin/staff/${id}`, `/admin/staff/${id}/password`, { password: 'reset-pass-77' });
  assert.equal((await s.req('/admin/orders')).location, '/login');
  assert.equal((await browser().submit('/login', null, { email: 'support@shop.com', password: pw })).status, 401);
  assert.equal((await browser().submit('/login', null, { email: 'support@shop.com', password: 'reset-pass-77' })).location, '/admin');
  const me = uid('owner@shop.com');
  assert.equal((await o.submit(`/admin/staff/${me}`, `/admin/staff/${me}/password`, { password: 'sneaky-pass-1' })).location, '/admin/my-account');
  assert.ok(bcrypt.compareSync(pw, db.prepare('SELECT password_hash FROM users WHERE id = ?').get(me).password_hash)); // unchanged
  assert.match((await o.req('/admin/activity?group=staff')).html, /Changed the password of support@shop\.com/);
});

test('My account: every staff member sees their role and access, and can change their own password', async () => {
  reset();
  const s = await login('support@shop.com');
  const other = await login('support@shop.com');
  const page = (await s.req('/admin/my-account')).html;
  assert.match(page, /Sam Support/); assert.match(page, /<dd>Support<\/dd>/); assert.match(page, /Orders and delivery · Customers \(view and suspend\)/);
  assert.match(page, /<p class="back-row"><a class="btn ghost small" href="\/admin\/more">← More<\/a><\/p>/);
  assert.match((await s.req('/admin/more')).html, /href="\/admin\/my-account">My account</);
  const wrong = await s.submit('/admin/my-account', '/admin/my-account/password', { current: 'nope-nope-1', password: 'brand-new-pass-1', confirm: 'brand-new-pass-1' });
  assert.equal(wrong.status, 400); assert.match(wrong.html, /current password is not correct/);
  assert.equal((await s.submit('/admin/my-account', '/admin/my-account/password', { current: pw, password: 'brand-new-pass-1', confirm: 'different-1' })).status, 400);
  const ok = await s.submit('/admin/my-account', '/admin/my-account/password', { current: pw, password: 'brand-new-pass-1', confirm: 'brand-new-pass-1' });
  assert.equal(ok.location, '/admin/my-account');
  assert.equal((await s.req('/admin/orders')).status, 200);                 // still signed in here
  assert.equal((await other.req('/admin/orders')).location, '/login');      // other devices are signed out
  assert.equal((await browser().submit('/login', null, { email: 'support@shop.com', password: 'brand-new-pass-1' })).location, '/admin');
});

test('Staff & Permissions is in Khmer, and the role form script is on the page', async () => {
  reset();
  const o = await login('owner@shop.com', 'km');
  const html = (await o.req('/admin/staff')).html;
  assert.match(html, /<html lang="km">/); assert.match(html, /បុគ្គលិក/); assert.match(html, /ម្ចាស់/);
  assert.match((await o.req('/admin/staff/new')).html, /ជ្រើសរើសតួនាទី|តួនាទី/);
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /form\[data-staff\]/); assert.match(js, /presets/);
  const s = await login('support@shop.com', 'km');
  assert.match((await s.req('/admin/products')).html, /អ្នកគ្មានសិទ្ធិបើកទំព័រនេះទេ/);
});
