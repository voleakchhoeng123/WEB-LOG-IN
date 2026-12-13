// End-to-end tests: start the real app and click through every flow with HTTP requests.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

let server, base, mailer, db;

before(async () => {
  db = openDb(':memory:');

  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false, mailer: undefined });
  mailer = built.mailer;
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;

});
after(() => server.close());

// A tiny browser: keeps cookies and finds the CSRF token on each page.
function browser() {
  const jar = new Map();
  async function req(path, { method = 'GET', form } = {}) {
    const res = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form && new URLSearchParams(form),
    });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    return { status: res.status, location: res.headers.get('location'), html: await res.text() };
  }
  const csrf = (html) => html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  async function submit(getPath, postPath, fields) {
    const page = await req(getPath);
    return req(postPath || getPath, { method: 'POST', form: { _csrf: csrf(page.html), ...fields } });
  }
  return { req, submit, csrf };
}

const pw = 'correct-horse-9';

test('register logs you in and shows your email', async () => {
  const b = browser();
  const r = await b.submit('/register', null, { name: 'Dara', email: 'Dara@Gmail.com', password: pw, confirm: pw });
  assert.equal(r.status, 302);
  const home = await b.req('/');
  assert.match(home.html, /Welcome, Dara/);
  assert.match((await b.req('/account')).html, /dara@gmail\.com/); // the email is on the Account page now
});

test('register rejects bad input and duplicates', async () => {
  const b = browser();
  let r = await b.submit('/register', null, { name: '', email: 'nope', password: 'short', confirm: 'other' });
  assert.equal(r.status, 400);
  assert.match(r.html, /valid email/);
  assert.match(r.html, /at least 8/);
  assert.match(r.html, /do not match/);
  r = await b.submit('/register', null, { name: 'X', email: 'dara@gmail.com', password: pw, confirm: pw });
  assert.equal(r.status, 400);
  assert.match(r.html, /already exists/);
});

test('POST without CSRF token is refused', async () => {
  const r = await browser().req('/login', { method: 'POST', form: { email: 'dara@gmail.com', password: pw } });
  assert.equal(r.status, 403);
});

test('login with right and wrong password, then logout', async () => {
  const b = browser();
  let r = await b.submit('/login', null, { email: 'dara@gmail.com', password: 'wrong-password' });
  assert.equal(r.status, 401);
  assert.match(r.html, /incorrect/);
  r = await b.submit('/login', null, { email: 'nobody@gmail.com', password: pw });
  assert.equal(r.status, 401);
  r = await b.submit('/login', null, { email: 'DARA@gmail.com', password: pw });
  assert.equal(r.status, 302);
  assert.match((await b.req('/')).html, /You are logged in/);
  r = await b.submit('/account', '/logout', {});
  assert.equal(r.status, 302);
  assert.doesNotMatch((await b.req('/')).html, /You are logged in/);
});

test('forgot + reset password, link is single-use and old sessions end', async () => {
  const other = browser(); // a second device that is logged in
  await other.submit('/login', null, { email: 'dara@gmail.com', password: pw });
  assert.match((await other.req('/')).html, /You are logged in/);

  const b = browser();
  const before = mailer.outbox.length;
  let r = await b.submit('/forgot', null, { email: 'dara@gmail.com' });
  assert.match(r.html, /we've sent a link/);
  assert.equal(mailer.outbox.length, before + 1);
  const link = mailer.outbox.at(-1).text.match(/http\S+\/reset\/(\S+)/);
  assert.ok(link, 'email contains reset link');
  const path = `/reset/${link[1]}`;

  r = await b.submit(path, null, { password: 'short', confirm: 'short' });
  assert.equal(r.status, 400);
  r = await b.submit(path, null, { password: 'brand-new-pass-1', confirm: 'brand-new-pass-1' });
  assert.equal(r.status, 302);
  assert.equal(r.location, '/login');

  assert.equal((await b.req(path)).status, 400, 'link cannot be reused');
  assert.doesNotMatch((await other.req('/')).html, /You are logged in/, 'other device logged out');
  r = await b.submit('/login', null, { email: 'dara@gmail.com', password: pw });
  assert.equal(r.status, 401, 'old password no longer works');
  r = await b.submit('/login', null, { email: 'dara@gmail.com', password: 'brand-new-pass-1' });
  assert.equal(r.status, 302);
});

test('forgot for unknown email gives the same answer and sends nothing', async () => {
  const before = mailer.outbox.length;
  const r = await browser().submit('/forgot', null, { email: 'stranger@gmail.com' });
  assert.match(r.html, /we've sent a link/);
  assert.equal(mailer.outbox.length, before);
});

test('expired and fake reset links are refused', async () => {
  const b = browser();
  await b.submit('/forgot', null, { email: 'dara@gmail.com' });
  const token = mailer.outbox.at(-1).text.match(/\/reset\/(\S+)/)[1];
  db.prepare('UPDATE password_resets SET expires_at = 0').run();
  assert.equal((await b.req(`/reset/${token}`)).status, 400);
  assert.equal((await b.req('/reset/' + 'a'.repeat(43))).status, 400);
});

test('names are HTML-escaped', async () => {
  const b = browser();
  await b.submit('/register', null, { name: '<script>x</script>', email: 'xss@gmail.com', password: pw, confirm: pw });
  const html = (await b.req('/')).html;
  assert.doesNotMatch(html, /<script>x/);
  assert.match(html, /&lt;script&gt;/);
});
