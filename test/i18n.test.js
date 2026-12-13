// English / Khmer: translation coverage, language switching, and no mix-ups between requests.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const km = require('../src/km');
const { ACTION_LABEL, GROUPS } = require('../src/activity');
const { PERMISSIONS, ROLES } = require('../src/staff');
const { NOTICE_TEXT } = require('../src/notices');
const { PROVINCES, STATUS_LABEL, PAYMENT_LABEL, TYPE_LABEL, TYPE_FORM_LABEL, RANGE_LABEL, STOCK_FILTER_LABEL, STATUS_FILTER_LABEL, DELIVERY_FILTER_LABEL } = require('../src/shopData');

let server, base, db, mailer;
before(async () => {
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false });
  mailer = built.mailer;
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = async (p, headers = {}) => {
  const res = await fetch(base + p, { redirect: 'manual', headers });
  return { status: res.status, location: res.headers.get('location'), cookie: res.headers.getSetCookie().join(';'), html: await res.text() };
};

// ---- Every fixed English string used by the code has a Khmer translation ----
function sourceKeys() {
  const keys = new Set();
  const lit = "(?:'((?:[^'\\\\]|\\\\.)*)'|\"((?:[^\"\\\\]|\\\\.)*)\")";
  const res = [
    new RegExp(`\\bt\\(\\s*${lit}`, 'g'),
    new RegExp(`errors\\.push\\(\\s*${lit}`, 'g'),
    new RegExp(`\\bfail\\(\\s*${lit}`, 'g'),
    new RegExp(`(?:heading|text): ${lit}`, 'g'),
    new RegExp(`render\\(req, ${lit}`, 'g'),
    new RegExp(`(?:field|textarea)\\('\\w+', ${lit}`, 'g'),
    new RegExp(`errors: \\[${lit}`, 'g'),
    new RegExp(`\\bkey: ${lit}`, 'g'),
  ];
  for (const f of ['app', 'shop', 'views', 'shopViews', 'adminViews', 'adminExtra', 'settings', 'account', 'accountViews', 'staffViews', 'staffRoutes', 'notices', 'proofs', 'coupons', 'photos']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', `${f}.js`), 'utf8');
    for (const re of res) for (const m of src.matchAll(re)) keys.add((m[1] ?? m[2]).replace(/\\'/g, "'"));
  }
  return keys;
}

test('every English string in the code has a Khmer translation', () => {
  const all = new Set([...sourceKeys(), ...PROVINCES, ...Object.values(STATUS_LABEL), ...Object.values(PAYMENT_LABEL),
    ...Object.values(TYPE_LABEL), ...Object.values(TYPE_FORM_LABEL), ...Object.values(RANGE_LABEL),
    ...Object.values(STOCK_FILTER_LABEL), ...Object.values(STATUS_FILTER_LABEL), ...Object.values(DELIVERY_FILTER_LABEL),
    ...Object.values(ACTION_LABEL), ...Object.values(GROUPS).map((g) => g.label),
    ...Object.values(NOTICE_TEXT), '{n} new updates', // chosen in code
    'JPG, PNG or WebP, up to 5 MB.', 'Payment screenshot', 'Payment screenshot (optional)', 'Send a different screenshot', 'Please choose a picture (JPG, PNG or WebP).',
    ...PERMISSIONS.map((p) => p.label), ...Object.values(ROLES).flatMap((r) => [r.label, r.blurb]), 'Custom', 'Everything, including staff',
    'Please choose a role.', 'Pick at least one thing this person can open.', // returned by the staff form, translated where shown
    'An expiry date is not a real date. Use YYYY-MM-DD, like 2026-12-31.', 'An expiry date has already passed.',
    'That coupon code is not valid.', 'That coupon code has expired.', 'That coupon code has been used up.', 'You have already used this coupon code.',
    'This coupon needs an order of at least {min}.', 'This order is too small for this coupon.', // returned by coupons.check, translated where shown
    'Item marked as expired. Stock is now {stock}.', 'Item is available again. Stock is now {stock}.',
    ...['Waiting for the shop', 'Approved', 'Rejected', 'Cancelled', 'Top-up', 'Order payment', 'Refund', 'Change by the shop']]); // chosen in code, not written inside t() // the last two are chosen in code, not written inside t()
  assert.ok(all.size > 100, `only found ${all.size} strings; the scanner may be broken`);
  const missing = [...all].filter((k) => !(k in km));
  assert.deepEqual(missing, [], `missing Khmer for:\n${missing.join('\n')}`);
});

test('Khmer translations keep the same {placeholders} and are not empty', () => {
  const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const [en, kh] of Object.entries(km)) {
    assert.ok(kh.trim(), `empty translation for "${en}"`);
    assert.equal(holes(kh), holes(en), `placeholders differ for "${en}"`);
  }
});

// ---- Switching ----
test('English is the default, with the switch in the header', async () => {
  const { html } = await get('/login');
  assert.match(html, /<html lang="en">/);
  assert.match(html, /Forgot password\?/);
  assert.match(html, /href="\/lang\/km\?next=%2Flogin"/);
});

test('browser language Khmer is picked up when there is no cookie', async () => {
  const { html } = await get('/login', { 'accept-language': 'km-KH,km;q=0.9,en;q=0.5' });
  assert.match(html, /<html lang="km">/);
  assert.match(html, /ភ្លេចពាក្យសម្ងាត់\?/);
});

test('/lang/km sets a cookie and returns to the page; the cookie wins', async () => {
  const r = await get('/lang/km?next=%2Fshop');
  assert.equal(r.status, 302);
  assert.equal(r.location, '/shop');
  assert.match(r.cookie, /lang=km/);
  const page = await get('/shop', { cookie: 'lang=km' });
  assert.match(page.html, /<html lang="km">/);
  assert.match(page.html, /ហាង/);
  const back = await get('/shop', { cookie: 'lang=en', 'accept-language': 'km' });
  assert.match(back.html, /<html lang="en">/);
});

test('language links cannot send people to another site', async () => {
  for (const next of ['//evil.com', 'https://evil.com', '/\\evil.com', '/lang/km', 'javascript:alert(1)']) {
    const r = await get(`/lang/km?next=${encodeURIComponent(next)}`);
    assert.equal(r.location, '/', `next=${next}`);
  }
  assert.doesNotMatch((await get('/lang/xx')).cookie, /lang=/);
});

test('products: Khmer name leads on Khmer pages, provinces are translated', async () => {
  db.prepare('INSERT INTO products (name, name_km, price_cents, stock, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('Kampot Pepper', 'ម្រេចកំពត', 650, 5, Date.now());
  const en = (await get('/shop/1')).html;
  assert.match(en, /<h1>Kampot Pepper<\/h1>\s*<p class="km" lang="km">ម្រេចកំពត<\/p>/);
  const kh = (await get('/shop/1', { cookie: 'lang=km' })).html;
  assert.match(kh, /<h1>ម្រេចកំពត<\/h1>\s*<p class="km" lang="en">Kampot Pepper<\/p>/);
  assert.match(kh, /ដាក់ក្នុងកន្ត្រក/);
  assert.match(kh, /26,700៛/); // riel stay in Latin digits
});

test('checkout page lists provinces in Khmer but submits the English name', async () => {
  const jar = new Map();
  const call = async (p, o = {}) => {
    const res = await fetch(base + p, { redirect: 'manual', ...o, headers: { ...(o.headers || {}),
      cookie: ['lang=km', ...[...jar].map(([k, v]) => `${k}=${v}`)].join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return { status: res.status, html: await res.text(), location: res.headers.get('location') };
  };
  const csrf = (h) => h.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o) });
  let page = await call('/register');
  await call('/register', form({ _csrf: csrf(page.html), name: 'Sok', email: 'sok@gmail.com', password: 'correct-horse-9', confirm: 'correct-horse-9' }));
  page = await call('/shop');
  await call('/cart/add', form({ _csrf: csrf(page.html), product_id: '1', qty: '1' }));
  page = await call('/checkout');
  assert.match(page.html, /<option value="Siem Reap">សៀមរាប<\/option>/);
  const bad = await call('/checkout', form({ _csrf: csrf(page.html), name: '', phone: '1', province: 'សៀមរាប', address: 'x', payment: 'cod' }));
  assert.equal(bad.status, 400);
  assert.match(bad.html, /សូមបញ្ចូលលេខទូរស័ព្ទកម្ពុជា/);
});

test('password-reset email is written in the visitor’s language', async () => {
  const csrfOf = (h) => h.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const page = await fetch(`${base}/forgot`, { headers: { cookie: 'lang=km' } });
  const sid = page.headers.getSetCookie()[0].split(';')[0];
  const csrf = csrfOf(await page.text());
  const res = await fetch(`${base}/forgot`, { method: 'POST', redirect: 'manual',
    headers: { cookie: `lang=km; ${sid}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: csrf, email: 'sok@gmail.com' }) });
  assert.equal(res.status, 200);
  const mail = mailer.outbox.at(-1);
  assert.match(mail.text, /សួស្តី Sok,/);
  assert.match(mail.text, /http\S+\/reset\/\S+/);
});

test('simultaneous English and Khmer requests never swap languages', async () => {
  // Wrong-password logins wait on bcrypt, so the requests genuinely overlap.
  const one = async (lang) => {
    const page = await fetch(`${base}/login`, { headers: { cookie: `lang=${lang}` } });
    const sid = page.headers.getSetCookie()[0].split(';')[0];
    const csrf = (await page.text()).match(/name="_csrf" value="([^"]+)"/)[1];
    const res = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual',
      headers: { cookie: `lang=${lang}; ${sid}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _csrf: csrf, email: 'nobody@gmail.com', password: 'wrong-pass-1' }) });
    return { lang, html: await res.text() };
  };
  const results = await Promise.all(Array.from({ length: 16 }, (_, i) => one(i % 2 ? 'km' : 'en')));
  for (const { lang, html } of results) {
    if (lang === 'km') {
      assert.match(html, /អ៊ីមែល ឬពាក្យសម្ងាត់មិនត្រឹមត្រូវ/);
      assert.doesNotMatch(html, /Email or password is incorrect/);
    } else {
      assert.match(html, /Email or password is incorrect/);
      assert.doesNotMatch(html, /មិនត្រឹមត្រូវ/);
    }
  }
});
