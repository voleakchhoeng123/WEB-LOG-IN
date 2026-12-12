const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const { openDb } = require('./db');
const { SqliteStore } = require('./sessionStore');
const { createMailer } = require('./mailer');
const { layout, views } = require('./views');

const RESET_TTL_MS = 60 * 60 * 1000; // reset links work for 1 hour
const BCRYPT_ROUNDS = 12;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createApp(config = {}) {
  const cfg = {
    baseUrl: (config.baseUrl || 'http://localhost:3000').replace(/\/$/, ''),
    sessionSecret: config.sessionSecret,
    dbFile: config.dbFile || path.join(__dirname, '..', 'data', 'app.db'),
    requireGmail: !!config.requireGmail,
    googleClientId: config.googleClientId,
    googleClientSecret: config.googleClientSecret,
    rateLimit: config.rateLimit !== false,
  };
  if (!cfg.sessionSecret || cfg.sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must be set to a random string of at least 32 characters (see .env.example).');
  }
  const https = cfg.baseUrl.startsWith('https://');
  const googleEnabled = !!(cfg.googleClientId && cfg.googleClientSecret);

  const db = config.db || openDb(cfg.dbFile);
  const mailer = config.mailer || createMailer({ user: config.gmailUser, appPassword: config.gmailAppPassword });
  const q = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    userByGoogle: db.prepare('SELECT * FROM users WHERE google_id = ?'),
    insertUser: db.prepare('INSERT INTO users (email, name, password_hash, google_id, created_at) VALUES (?, ?, ?, ?, ?)'),
    setPassword: db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
    linkGoogle: db.prepare('UPDATE users SET google_id = ? WHERE id = ?'),
    insertReset: db.prepare('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)'),
    resetByHash: db.prepare('SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?'),
    clearResets: db.prepare('DELETE FROM password_resets WHERE user_id = ?'),
    killSessions: db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ?"),
  };
  // Used so a login for an unknown email takes as long as one for a real email.
  const dummyHash = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

  const app = express();
  app.disable('x-powered-by');
  if (https) app.set('trust proxy', 1);
  app.use(helmet({
    strictTransportSecurity: https,
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: https ? [] : null } },
  }));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use(express.urlencoded({ extended: false, limit: '10kb' }));
  app.use(session({
    name: 'sid',
    secret: cfg.sessionSecret,
    store: new SqliteStore(db),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: https, maxAge: 7 * 24 * 60 * 60 * 1000 },
  }));

  // Per-session CSRF token, checked on every POST.
  const csrfToken = (req) => (req.session.csrf ||= crypto.randomBytes(24).toString('hex'));
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    const sent = String(req.body?._csrf || '');
    const ok = req.session.csrf && sent.length === req.session.csrf.length &&
      crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(req.session.csrf));
    if (!ok) return res.status(403).send(render(req, 'Error', views.message({ heading: 'Form expired', text: 'Please go back, refresh the page and try again.' })));
    next();
  });

  // Load the logged-in user for every request.
  app.use((req, res, next) => {
    req.user = req.session.userId ? q.userById.get(req.session.userId) : null;
    if (req.session.userId && !req.user) delete req.session.userId;
    next();
  });

  function render(req, title, body) {
    const flash = req.session.flash;
    delete req.session.flash;
    const user = req.user ? { ...req.user, csrf: csrfToken(req) } : null;
    return layout({ title, body, user, flash });
  }
  const flash = (req, type, text) => { req.session.flash = { type, text }; };

  function logIn(req, user) {
    return new Promise((resolve, reject) => {
      const keepFlash = req.session.flash;
      req.session.regenerate((err) => { // new session id stops session-fixation attacks
        if (err) return reject(err);
        req.session.userId = user.id;
        if (keepFlash) req.session.flash = keepFlash;
        resolve();
      });
    });
  }

  const limiter = (max) => cfg.rateLimit
    ? rateLimit({ windowMs: 15 * 60 * 1000, limit: max, standardHeaders: 'draft-8', legacyHeaders: false,
        handler: (req, res) => res.status(429).send(render(req, 'Slow down',
          views.message({ heading: 'Too many attempts', text: 'Please wait 15 minutes and try again.' }))) })
    : (req, res, next) => next();
  const guestOnly = (req, res, next) => (req.user ? res.redirect('/') : next());

  // ---------- Pages ----------
  app.get('/', (req, res) => res.send(render(req, 'Home', views.home({ user: req.user }))));

  app.get('/register', guestOnly, (req, res) =>
    res.send(render(req, 'Create account', views.register({ csrf: csrfToken(req), google: googleEnabled }))));

  app.post('/register', limiter(20), guestOnly, async (req, res) => {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const confirm = String(req.body.confirm || '');
    const errors = [];
    if (!name) errors.push('Please enter your name.');
    if (name.length > 80) errors.push('Name is too long.');
    if (!EMAIL_RE.test(email) || email.length > 254) errors.push('Please enter a valid email address.');
    else if (cfg.requireGmail && !email.endsWith('@gmail.com')) errors.push('Please use a @gmail.com address.');
    if (password.length < 8) errors.push('Password must be at least 8 characters.');
    if (password.length > 72) errors.push('Password must be 72 characters or fewer.');
    if (password !== confirm) errors.push('Passwords do not match.');
    if (!errors.length && q.userByEmail.get(email)) errors.push('An account with this email already exists. Try logging in.');
    if (errors.length) {
      return res.status(400).send(render(req, 'Create account',
        views.register({ csrf: csrfToken(req), values: { name, email }, errors, google: googleEnabled })));
    }
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const { lastInsertRowid } = q.insertUser.run(email, name, hash, null, Date.now());
    flash(req, 'success', 'Your account is ready. Welcome!');
    await logIn(req, { id: Number(lastInsertRowid) });
    res.redirect('/');
  });

  app.get('/login', guestOnly, (req, res) =>
    res.send(render(req, 'Log in', views.login({ csrf: csrfToken(req), google: googleEnabled }))));

  app.post('/login', limiter(10), guestOnly, async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const user = q.userByEmail.get(email);
    const ok = await bcrypt.compare(password, user?.password_hash || dummyHash);
    if (!user || !user.password_hash || !ok) {
      const errors = [user && !user.password_hash
        ? 'This account uses Google sign-in. Click "Continue with Google", or reset your password to add one.'
        : 'Email or password is incorrect.'];
      return res.status(401).send(render(req, 'Log in',
        views.login({ csrf: csrfToken(req), values: { email }, errors, google: googleEnabled })));
    }
    await logIn(req, user);
    res.redirect('/');
  });

  app.post('/logout', (req, res, next) => {
    req.session.destroy((err) => {
      if (err) return next(err);
      res.clearCookie('sid');
      res.redirect('/');
    });
  });

  // ---------- Forgot / reset password ----------
  app.get('/forgot', (req, res) =>
    res.send(render(req, 'Reset password', views.forgot({ csrf: csrfToken(req) }))));

  app.post('/forgot', limiter(5), async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      return res.status(400).send(render(req, 'Reset password',
        views.forgot({ csrf: csrfToken(req), values: { email }, errors: ['Please enter a valid email address.'] })));
    }
    const user = q.userByEmail.get(email);
    if (user) {
      const token = crypto.randomBytes(32).toString('base64url');
      q.clearResets.run(user.id); // only the newest link works
      q.insertReset.run(user.id, sha256(token), Date.now() + RESET_TTL_MS);
      const link = `${cfg.baseUrl}/reset/${token}`;
      try {
        await mailer.send({
          to: user.email,
          subject: 'Reset your password',
          text: `Hi ${user.name},\n\nSomeone asked to reset the password for your account.\n` +
            `Open this link within 1 hour to choose a new password:\n\n${link}\n\n` +
            `If this wasn't you, you can ignore this email; your password won't change.`,
          html: `<p>Hi ${escHtml(user.name)},</p><p>Someone asked to reset the password for your account.</p>` +
            `<p><a href="${link}">Choose a new password</a> (works for 1 hour)</p>` +
            `<p>If this wasn't you, you can ignore this email; your password won't change.</p>`,
        });
      } catch (err) {
        console.error('Could not send reset email:', err.message);
      }
    }
    // Same answer whether or not the account exists, so emails can't be probed.
    res.send(render(req, 'Reset password', views.forgot({ csrf: csrfToken(req), values: { email }, sent: true })));
  });

  const findReset = (token) => (/^[A-Za-z0-9_-]{43}$/.test(token) ? q.resetByHash.get(sha256(token), Date.now()) : null);

  app.get('/reset/:token', (req, res) => {
    if (!findReset(req.params.token)) return res.status(400).send(render(req, 'Link expired', views.resetInvalid()));
    res.send(render(req, 'New password', views.reset({ csrf: csrfToken(req), token: req.params.token })));
  });

  app.post('/reset/:token', limiter(10), async (req, res) => {
    const reset = findReset(req.params.token);
    if (!reset) return res.status(400).send(render(req, 'Link expired', views.resetInvalid()));
    const password = String(req.body.password || '');
    const errors = [];
    if (password.length < 8) errors.push('Password must be at least 8 characters.');
    if (password.length > 72) errors.push('Password must be 72 characters or fewer.');
    if (password !== String(req.body.confirm || '')) errors.push('Passwords do not match.');
    if (errors.length) {
      return res.status(400).send(render(req, 'New password',
        views.reset({ csrf: csrfToken(req), token: req.params.token, errors })));
    }
    q.setPassword.run(await bcrypt.hash(password, BCRYPT_ROUNDS), reset.user_id);
    q.clearResets.run(reset.user_id);
    q.killSessions.run(reset.user_id); // log out everywhere else
    flash(req, 'success', 'Password changed. You can log in with your new password.');
    res.redirect('/login');
  });

  // ---------- Sign in with Google (optional) ----------
  if (googleEnabled) {
    const redirectUri = `${cfg.baseUrl}/auth/google/callback`;
    app.get('/auth/google', (req, res) => {
      req.session.oauthState = crypto.randomBytes(16).toString('hex');
      const params = new URLSearchParams({
        client_id: cfg.googleClientId, redirect_uri: redirectUri, response_type: 'code',
        scope: 'openid email profile', state: req.session.oauthState, prompt: 'select_account',
      });
      res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
    });

    app.get('/auth/google/callback', async (req, res) => {
      const fail = (text) => { flash(req, 'error', text); res.redirect('/login'); };
      const expected = req.session.oauthState;
      delete req.session.oauthState;
      if (!expected || req.query.state !== expected) return fail('Google sign-in expired. Please try again.');
      if (req.query.error || !req.query.code) return fail('Google sign-in was cancelled.');
      try {
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code: String(req.query.code), client_id: cfg.googleClientId, client_secret: cfg.googleClientSecret,
            redirect_uri: redirectUri, grant_type: 'authorization_code',
          }),
        });
        if (!tokenRes.ok) throw new Error(`token exchange ${tokenRes.status}`);
        const { access_token } = await tokenRes.json();
        const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { Authorization: `Bearer ${access_token}` },
        });
        if (!infoRes.ok) throw new Error(`userinfo ${infoRes.status}`);
        const info = await infoRes.json();
        if (!info.sub || !info.email || !info.email_verified) return fail('Your Google email is not verified.');
        const email = info.email.toLowerCase();
        let user = q.userByGoogle.get(info.sub) || q.userByEmail.get(email);
        if (user && !user.google_id) q.linkGoogle.run(info.sub, user.id);
        if (!user) {
          const { lastInsertRowid } = q.insertUser.run(email, info.name || email.split('@')[0], null, info.sub, Date.now());
          user = { id: Number(lastInsertRowid) };
        }
        await logIn(req, user);
        res.redirect('/');
      } catch (err) {
        console.error('Google sign-in failed:', err.message);
        fail('Google sign-in failed. Please try again.');
      }
    });
  }

  app.use((req, res) => res.status(404).send(render(req, 'Not found', views.message({ heading: 'Page not found', text: "That page doesn't exist." }))));
  app.use((err, req, res, _next) => {
    console.error(err);
    res.status(500).send(layout({ title: 'Error', body: views.message({ heading: 'Something went wrong', text: 'Please try again.' }) }));
  });

  return { app, db, mailer };
}

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { createApp };
