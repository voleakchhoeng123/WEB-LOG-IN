// Tests "Continue with Google" with Google's servers faked out.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, db;
const realFetch = globalThis.fetch;
let googleUser = { sub: 'g-123', email: 'Lina@gmail.com', email_verified: true, name: 'Lina' };

before(async () => {
  globalThis.fetch = async (url, opts) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      assert.match(String(opts.body), /code=good-code/);
      return new Response(JSON.stringify({ access_token: 'at' }), { status: 200 });
    }
    if (String(url).startsWith('https://openidconnect.googleapis.com/')) {
      return new Response(JSON.stringify(googleUser), { status: 200 });
    }
    return realFetch(url, opts);
  };
  db = openDb(':memory:');
  const { app } = createApp({ sessionSecret: 'y'.repeat(40), db, rateLimit: false,
    googleClientId: 'cid', googleClientSecret: 'secret' });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); globalThis.fetch = realFetch; });

function browser() {
  const jar = new Map();
  return async (path) => {
    const res = await fetch(base + path, { redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return { status: res.status, location: res.headers.get('location'), html: await res.text() };
  };
}

test('login page shows the Google button', async () => {
  assert.match((await browser()('/login')).html, /Continue with Google/);
});

test('Google sign-in creates an account and logs in', async () => {
  const go = browser();
  const start = await go('/auth/google');
  assert.equal(start.status, 302);
  const url = new URL(start.location);
  assert.equal(url.host, 'accounts.google.com');
  const state = url.searchParams.get('state');
  const cb = await go(`/auth/google/callback?state=${state}&code=good-code`);
  assert.equal(cb.location, '/');
  assert.match((await go('/')).html, /Welcome, Lina/);
});

test('wrong state is refused', async () => {
  const go = browser();
  await go('/auth/google');
  const cb = await go('/auth/google/callback?state=forged&code=good-code');
  assert.equal(cb.location, '/login');
  assert.doesNotMatch((await go('/')).html, /You are logged in/);
});

test('unverified Google email is refused', async () => {
  googleUser = { sub: 'g-999', email: 'bad@gmail.com', email_verified: false, name: 'Bad' };
  const go = browser();
  const state = new URL((await go('/auth/google')).location).searchParams.get('state');
  await go(`/auth/google/callback?state=${state}&code=good-code`);
  assert.match((await go('/login')).html, /not verified/);
});

test('admin accounts cannot be entered through Google', async () => {
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@gmail.com', 'Boss', 'x', 1, 1)").run();
  googleUser = { sub: 'g-boss', email: 'Boss@gmail.com', email_verified: true, name: 'Boss' };
  const go = browser();
  const state = new URL((await go('/auth/google')).location).searchParams.get('state');
  const cb = await go(`/auth/google/callback?state=${state}&code=good-code`);
  assert.equal(cb.location, '/login');
  assert.match((await go('/login')).html, /Admin accounts cannot sign in with Google\. Please log in with your email and password/);
  assert.doesNotMatch((await go('/')).html, /You are logged in/);
  assert.equal(db.prepare("SELECT google_id FROM users WHERE email = 'boss@gmail.com'").get().google_id, null); // never linked
});
