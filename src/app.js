const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const compression = require('compression');
const { rateLimit } = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const { openDb } = require('./db');
const { SqliteStore } = require('./sessionStore');
const { createMailer } = require('./mailer');
const { createVerify, registerVerify } = require('./verify');
const { layout, views, safeNext } = require('./views');
const { createChat } = require('./backoffice');
const { chatButton } = require('./backofficeViews');
const { t, detect, runWith } = require('./i18n');
const { registerShop } = require('./shop');
const { normalizePhone } = require('./phone');
const { permissionsOf } = require('./staff');
const { createNotifier } = require('./telegram');
const { createSettings } = require('./settings');
const { createActivity } = require('./activity');
const { createNotices } = require('./notices');
const { uploadParser, MAX_PROOF } = require('./proofs');
const { photoParser, MAX_PHOTO } = require('./photos');
const { payQrParser, MAX_QR } = require('./payQr');
const twofa = require('./twofa');
const { createHealth } = require('./health');
const { createBackups } = require('./backup');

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
  const shop = {
    khrRate: Number(config.khrRate) > 0 ? Math.round(Number(config.khrRate)) : 4100, // riel per US dollar
    deliveryPhnomPenh: config.deliveryPhnomPenh ?? 150, // US cents
    deliveryProvince: config.deliveryProvince ?? 300,
    payments: config.payments || {}, // { aba, wing, acleda }: text shown to customers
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
  const activity = createActivity(db);
  // Used so a login for an unknown email takes as long as one for a real email.
  const dummyHash = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

  const notices = createNotices({ db, mailer, baseUrl: cfg.baseUrl });
  // New customers confirm their email before checkout and top-ups. On by default when the shop can send email (Gmail set up).
  const verify = createVerify({ db, mailer, baseUrl: cfg.baseUrl, required: config.verifyEmail ?? mailer.mode === 'gmail' });

  const app = express();
  app.disable('x-powered-by');
  if (https) app.set('trust proxy', 1);
  app.use(helmet({
    strictTransportSecurity: https,
    contentSecurityPolicy: { directives: {
      upgradeInsecureRequests: https ? [] : null,
      imgSrc: ["'self'", 'data:', 'https:'], // product photos are linked by https address
      formAction: ["'self'", 'https://t.me'], // "Link Telegram" sends the customer on to the shop's bot
    } },
  }));
  // For uptime monitors and host health checks. Placed before sessions so pings create no cookies.
  app.get('/healthz', (req, res) => {
    db.prepare('SELECT 1').get();
    res.set('Cache-Control', 'no-store').type('text').send('ok');
  });
  // Style, scripts and icons are sent compressed (about 5 times smaller on phone data). Pages are not:
  // they carry security tokens, and compressing those over https can leak them (the BREACH attack).
  app.use(compression({ filter: (req, res) => /\.(css|js|svg|webmanifest)$/.test(req.path) && compression.filter(req, res) }));
  // Files linked with ?v=<fingerprint> (see asset() in views.js) never change under that address, so phones keep them for a year.
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    setHeaders: (res) => { if (res.req.query.v) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); },
  }));
  app.use(session({
    name: 'sid',
    secret: cfg.sessionSecret,
    store: new SqliteStore(db),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: https, maxAge: 7 * 24 * 60 * 60 * 1000 },
  }));

  // Forms are small, so anything over 10 KB is refused. The one exception: a signed-in admin pasting a long
  // list of links or codes on a product's items page or in the new-product form (up to 1000 items of 500 characters).
  const smallForm = express.urlencoded({ extended: false, limit: '10kb' });
  const bigForm = express.urlencoded({ extended: false, limit: '2mb' });
  const ITEMS_PAGE = /^\/admin\/products(\/\d+\/items)?$/; // the items page, and the new-product form (it can include a pasted list)
  app.use((req, res, next) => (req.session.adminLogin && ITEMS_PAGE.test(req.path) ? bigForm : smallForm)(req, res, next));

  // Payment screenshots arrive as file uploads; only signed-in customers, only on the upload addresses.
  app.use(uploadParser((req, res) => res.status(413).send(render(req, 'Error', views.message({
    heading: 'That file is too big', text: t('Please go back and choose a picture smaller than {n} MB.', { n: MAX_PROOF / 1024 / 1024 }) })))));
  // Product photos arrive with the product form; only signed-in admins, only on the product form addresses.
  app.use(photoParser((req, res) => res.status(413).send(render(req, 'Error', views.message({
    heading: 'That file is too big', text: t('Please go back and choose a picture smaller than {n} MB.', { n: MAX_PHOTO / 1024 / 1024 }) })))));
  // The shop's own bank QR pictures arrive with the Payments form; only signed-in admins, only on that address.
  app.use(payQrParser((req, res) => res.status(413).send(render(req, 'Error', views.message({
    heading: 'That file is too big', text: t('Please go back and choose a picture smaller than {n} MB.', { n: MAX_QR / 1024 / 1024 }) })))));

  // From here on, every request knows its language (cookie, else browser preference, else English).
  // This sits after the body parser and session on purpose: those hand over to us from callbacks.
  app.use((req, res, next) => runWith(detect(req), next));

  app.get('/lang/:code', (req, res) => {
    if (['en', 'km'].includes(req.params.code)) {
      res.cookie('lang', req.params.code, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax', secure: https, path: '/' });
    }
    res.redirect(safeNext(String(req.query.next || '')));
  });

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
  // Admin and customer access are kept apart: an admin account only counts inside a session that was
  // started by signing in as that admin, and a customer account never counts as an admin.
  app.use((req, res, next) => {
    let user = req.session.userId ? q.userById.get(req.session.userId) : null;
    if (user && !!user.is_admin !== !!req.session.adminLogin) user = null; // e.g. promoted while signed in: sign in again
    if (user && user.suspended_at) user = null; // suspended (a customer, or a staff member): signed out at once
    if (req.session.userId && !user) { delete req.session.userId; delete req.session.adminLogin; }
    req.user = user;
    // Remember the language a customer reads, for the emails sent to them later.
    if (user && !user.is_admin && user.lang !== detect(req)) db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(detect(req), user.id);
    next();
  });

  // Link-preview details for a page. Pages can pass their own (a product: its photo, price and description);
  // everything else shows the shop's picture and tagline. Admin pages get none.
  const SHARE_IMAGE = { image: `${cfg.baseUrl}/og.png`, imageWidth: 1200, imageHeight: 630 };
  function shareMeta(req, title, meta) {
    if (req.path.startsWith('/admin')) return null;
    const own = meta || {};
    const image = own.image ? { image: own.image.startsWith('/') ? cfg.baseUrl + own.image : own.image } : SHARE_IMAGE;
    return {
      title: own.title || (req.path === '/' ? `SELLING KH · ${t('Digital products, delivered fast.')}` : `${t(title)} · SELLING KH`),
      description: own.description || t('Game top-ups, gift cards, subscriptions and software. Scan KHQR with any bank app or pay from your balance, and get your code or link right after payment.'),
      url: cfg.baseUrl + req.path, type: own.type, price: own.price, ...image,
    };
  }

  const chatSetting = createChat(db);
  function render(req, title, body, meta) {
    const flash = req.session.flash;
    delete req.session.flash;
    const user = req.user ? { ...req.user, csrf: csrfToken(req), perms: permissionsOf(req.user), unread: req.user.is_admin ? 0 : notices.unread(req.user.id) } : null;
    const cartCount = Object.values(req.session.cart || {}).reduce((n, v) => n + (Number(v) || 0), 0);
    let path = req.method === 'GET' ? req.originalUrl : '/';
    if (req.method !== 'GET') { // after a failed form, stay on the page the form came from
      try { const r = new URL(req.get('referer') || ''); if (r.host === req.get('host')) path = r.pathname + r.search; } catch { /* no referer */ }
    }
    const unconfirmed = req.user && !verify.isVerified(req.user) && !req.path.startsWith('/verify')
      ? `<div class="verify-bar">✉️ <span>${t('Please confirm your email: we sent a link to {email}.', { email: escHtml(req.user.email) })}</span> <a class="btn small" href="/verify">${t('Open')}</a></div>` : '';
    // The Telegram chat button: shop pages only, never for the shop's own staff.
    const chat = req.user?.is_admin || req.path.startsWith('/admin') ? '' : chatButton(chatSetting.username());
    return layout({ title, body: unconfirmed + body, user, flash, cartCount, path, chat, meta: req.method === 'GET' ? shareMeta(req, title, meta) : null });
  }
  const flash = (req, type, text) => { req.session.flash = { type, text }; };

  function logIn(req, user, { admin = false } = {}) {
    return new Promise((resolve, reject) => {
      const keepFlash = req.session.flash;
      const keepCart = req.session.cart; // a guest's cart follows them into their account
      req.session.regenerate((err) => { // new session id stops session-fixation attacks
        if (err) return reject(err);
        req.session.userId = user.id;
        if (keepFlash) req.session.flash = keepFlash;
        if (keepCart) req.session.cart = keepCart;
        if (admin) req.session.adminLogin = true;
        resolve();
      });
    });
  }

  const limiter = (max) => cfg.rateLimit
    ? rateLimit({ windowMs: 15 * 60 * 1000, limit: max, standardHeaders: 'draft-8', legacyHeaders: false,
        handler: (req, res) => res.status(429).send(render(req, 'Slow down',
          views.message({ heading: 'Too many attempts', text: 'Please wait 15 minutes and try again.' }))) })
    : (req, res, next) => next();
  const guestOnly = (req, res, next) => (req.user ? res.redirect(req.user.is_admin ? '/admin' : '/') : next());

  // ---------- Email confirmation (also guards checkout and top-ups, so it comes before the shop's routes) ----------
  registerVerify(app, { db, render, csrfToken, flash, limiter, verify, views, EMAIL_RE, requireGmail: cfg.requireGmail });

  // ---------- Pages ----------

  app.get('/register', guestOnly, (req, res) =>
    res.send(render(req, 'Create account', views.register({ csrf: csrfToken(req), google: googleEnabled }))));

  app.post('/register', limiter(20), guestOnly, async (req, res) => {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const confirm = String(req.body.confirm || '');
    const phoneRaw = String(req.body.phone || '').trim();
    const contact = String(req.body.contact || '').trim();
    const errors = [];
    if (!name) errors.push('Please enter your name.');
    if (name.length > 80) errors.push('Name is too long.');
    if (!EMAIL_RE.test(email) || email.length > 254) errors.push('Please enter a valid email address.');
    else if (cfg.requireGmail && !email.endsWith('@gmail.com')) errors.push('Please use a @gmail.com address.');
    if (password.length < 8) errors.push('Password must be at least 8 characters.');
    if (password.length > 72) errors.push('Password must be 72 characters or fewer.');
    if (password !== confirm) errors.push('Passwords do not match.');
    const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
    if (phoneRaw && !phone) errors.push('Please enter a valid Cambodian phone number, like 012 345 678.');
    if (contact.length > 100) errors.push('Your contact is too long (100 characters at most).');
    if (!errors.length && q.userByEmail.get(email)) errors.push('An account with this email already exists. Try logging in.');
    if (errors.length) {
      return res.status(400).send(render(req, 'Create account',
        views.register({ csrf: csrfToken(req), values: { name, email, phone: phoneRaw, contact }, errors, google: googleEnabled })));
    }
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const { lastInsertRowid } = q.insertUser.run(email, name, hash, null, Date.now());
    if (phone || contact) db.prepare('UPDATE users SET phone = ?, contact = ? WHERE id = ?').run(phone, contact || null, Number(lastInsertRowid));
    if (req.session.ref) app.locals.promos?.attach(Number(lastInsertRowid), Number(req.session.ref)); // came from a friend's invite link
    if (verify.required) {
      db.prepare('UPDATE users SET email_verified_at = NULL WHERE id = ?').run(Number(lastInsertRowid));
      await verify.send({ id: Number(lastInsertRowid), name, email });
      flash(req, 'success', t('Your account is ready. We sent a link to {email}: open it to confirm your email.', { email }));
    } else {
      db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ?').run(Date.now(), Number(lastInsertRowid));
      flash(req, 'success', t('Your account is ready. Welcome!'));
    }
    await logIn(req, { id: Number(lastInsertRowid) });
    res.redirect('/');
  });

  // One Log in page for everybody. An admin account signs in here too and lands on the Dashboard;
  // it gets an admin-only session (no cart, no shopping), so the two kinds of access still never mix.
  app.get('/login', guestOnly, (req, res) =>
    res.send(render(req, 'Log in', views.login({ csrf: csrfToken(req), google: googleEnabled }))));

  const signIn = async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const user = q.userByEmail.get(email);
    const ok = await bcrypt.compare(password, user?.password_hash || dummyHash);
    const fail = (status, error) => res.status(status).send(render(req, 'Log in',
      views.login({ csrf: csrfToken(req), values: { email }, errors: [error], google: googleEnabled })));
    if (!user || !user.password_hash || !ok) {
      return fail(401, user && !user.password_hash
        ? 'This account uses Google sign-in. Click "Continue with Google", or reset your password to add one.'
        : 'Email or password is incorrect.');
    }
    if (user.suspended_at) return fail(403, 'This account has been suspended. Please contact the shop.');
    if (user.is_admin && user.totp_on_at) { // the password was right; now the code from the phone
      req.session.pending2fa = { id: user.id, at: Date.now(), tries: 0 };
      return res.redirect('/login/code');
    }
    if (user.is_admin) {
      await logIn(req, user, { admin: true });
      activity.log(user.id, 'admin.login', {});
      return res.redirect('/admin');
    }
    await logIn(req, user);
    res.redirect('/');
  };
  app.post('/login', limiter(10), signIn);

  // ---------- Two-step login: the second step (admins who turned it on) ----------
  const PENDING_TTL = 5 * 60 * 1000;
  const pendingUser = (req) => {
    const p = req.session.pending2fa;
    if (!p || Date.now() - p.at > PENDING_TTL) { delete req.session.pending2fa; return null; }
    const u = q.userById.get(p.id);
    return u && u.is_admin && u.totp_on_at && !u.suspended_at ? u : null;
  };
  app.get('/login/code', guestOnly, (req, res) => {
    if (!pendingUser(req)) { flash(req, 'error', t('Please log in again.')); return res.redirect('/login'); }
    res.send(render(req, 'Login code', views.loginCode({ csrf: csrfToken(req) })));
  });
  app.post('/login/code', limiter(10), guestOnly, async (req, res) => {
    const u = pendingUser(req);
    if (!u) { flash(req, 'error', t('Please log in again.')); return res.redirect('/login'); }
    const typed = String(req.body.code || '').trim();
    let ok = false; let viaRecovery = false;
    const step = twofa.verify(u.totp_secret, typed, { lastStep: u.totp_last_step });
    if (step !== null) {
      ok = db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?').run(step, u.id, step).changes === 1;
    } else if (twofa.looksLikeRecovery(typed)) {
      let left = []; try { left = JSON.parse(u.totp_recovery || '[]'); } catch { /* none */ }
      const h = twofa.hashCode(typed);
      if (left.includes(h)) {
        db.prepare('UPDATE users SET totp_recovery = ? WHERE id = ?').run(JSON.stringify(left.filter((x) => x !== h)), u.id);
        ok = true; viaRecovery = true;
      }
    }
    if (!ok) {
      req.session.pending2fa.tries += 1;
      if (req.session.pending2fa.tries >= 5) { // too many wrong codes: start again from the password
        delete req.session.pending2fa;
        flash(req, 'error', t('Too many wrong codes. Please log in again.'));
        return res.redirect('/login');
      }
      return res.status(401).send(render(req, 'Login code', views.loginCode({ csrf: csrfToken(req), errors: ['That code is not right. Check the time on your phone and try the newest code.'] })));
    }
    delete req.session.pending2fa;
    await logIn(req, u, { admin: true });
    activity.log(u.id, 'admin.login', {});
    if (viaRecovery) {
      activity.log(u.id, 'admin.recovery_used', {});
      flash(req, 'success', t('You used a recovery code. It cannot be used again. Make new codes in My account if few are left.'));
    }
    res.redirect('/admin');
  });
  // The old admin address keeps working: the page now sends you to the shared Log in page, and a form posted there still signs in.
  app.get('/admin/login', (req, res) => res.redirect(req.user?.is_admin ? '/admin' : '/login'));
  app.post('/admin/login', limiter(10), signIn);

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
        const hi = t('Hi {name},', { name: user.name });
        const ask = t('Someone asked to reset the password for your account.');
        const open = t('Open this link within 1 hour to choose a new password:');
        const ignore = t("If this wasn't you, you can ignore this email; your password won't change.");
        await mailer.send({
          to: user.email,
          subject: t('Reset your password'),
          text: `${hi}\n\n${ask}\n${open}\n\n${link}\n\n${ignore}`,
          html: `<p>${escHtml(hi)}</p><p>${ask}</p>` +
            `<p><a href="${link}">${t('Choose a new password')}</a> (${t('works for 1 hour')})</p><p>${ignore}</p>`,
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
    verify.markVerified(reset.user_id); // the link came by email, so the address is theirs
    q.clearResets.run(reset.user_id);
    q.killSessions.run(reset.user_id); // log out everywhere else
    flash(req, 'success', t('Password changed. You can log in with your new password.'));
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
      const fail = (text) => { flash(req, 'error', t(text)); res.redirect('/login'); };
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
        if (user?.is_admin) return fail('Admin accounts cannot sign in with Google. Please log in with your email and password.');
        if (user?.suspended_at) return fail('This account has been suspended. Please contact the shop.');
        if (user && !user.google_id) q.linkGoogle.run(info.sub, user.id);
        if (!user) {
          const { lastInsertRowid } = q.insertUser.run(email, info.name || email.split('@')[0], null, info.sub, Date.now());
          user = { id: Number(lastInsertRowid) };
          if (req.session.ref) app.locals.promos?.attach(user.id, Number(req.session.ref));
        }
        verify.markVerified(user.id); // Google has checked this address
        await logIn(req, user);
        res.redirect('/');
      } catch (err) {
        console.error('Google sign-in failed:', err.message);
        fail('Google sign-in failed. Please try again.');
      }
    });
  }

  const notifier = createNotifier({ db, settings: createSettings(db, shop.payments), telegram: config.telegram, baseUrl: cfg.baseUrl,
    log: (m) => console.error(m) });
  const health = createHealth({ db, notifier, settings: createSettings(db, shop.payments), log: (m) => console.error(m) });
  const bk = config.backup || {};
  const backups = createBackups({ db, dir: bk.dir || path.join(__dirname, '..', 'backups'), keep: bk.keep || 14,
    passphrase: bk.passphrase || '', hour: Number.isInteger(bk.hour) ? bk.hour : 3, telegram: config.telegram || {}, log: (m) => console.error(m) });
  registerShop(app, { db, render, csrfToken, flash, limiter, shop, notifier, notices, backups, bakong: { token: config.bakongToken, apiBase: config.bakongApi } });

  app.use((req, res) => res.status(404).send(render(req, 'Not found', views.message({ heading: 'Page not found', text: "That page doesn't exist." }))));
  app.use((err, req, res, _next) => {
    if (err.type === 'entity.too.large') { // a form bigger than allowed
      return res.status(413).send(layout({ title: 'Error',
        body: views.message({ heading: 'Too much data', text: 'That is too much to send at once. Please send less and try again.' }) }));
    }
    console.error(err);
    health.error(err, `${req.method} ${req.path}`).catch(() => {});
    res.status(500).send(layout({ title: 'Error', body: views.message({ heading: 'Something went wrong', text: 'Please try again.' }) }));
  });

  return { app, db, mailer, notifier, health, backups, expireUnpaid: app.locals.expireUnpaid, checkKhqr: app.locals.checkKhqr, tgActions: app.locals.tgActions };
}

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { createApp };
