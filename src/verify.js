// Email confirmation for new customer accounts.
//
// After signing up, a customer gets an email with a link. They can browse and log in straight away, but checkout and
// top-ups wait until the link is opened, so order emails and codes always go to an address that really is theirs.
// - Accounts made before this existed, admins, and Google sign-ins count as confirmed.
// - A reset-password link also proves the address, so it confirms it too.
// - On the confirm page a customer can send the link again (at most once a minute) or fix a mistyped address.
// - Only a hash of the link's token is stored; a link works for 48 hours and only the newest one works.

const crypto = require('node:crypto');
const { t } = require('./i18n');

const LINK_TTL = 48 * 60 * 60 * 1000;
const RESEND_AFTER = 60 * 1000;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function createVerify({ db, mailer, baseUrl, required = true, log = (m) => console.error(m) }) {
  const isVerified = (u) => !required || !u || !!u.is_admin || !!u.email_verified_at;
  const markVerified = (userId) => {
    db.prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?').run(Date.now(), userId);
    db.prepare('DELETE FROM email_checks WHERE user_id = ?').run(userId);
  };
  // Sends a new link (the old one stops working). Never throws: returns true when the email went out.
  async function send(u) {
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare(`INSERT INTO email_checks (user_id, token_hash, expires_at, sent_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at, sent_at = excluded.sent_at`)
      .run(u.id, sha256(token), Date.now() + LINK_TTL, Date.now());
    const link = `${String(baseUrl).replace(/\/$/, '')}/verify/${token}`;
    const hi = t('Hi {name},', { name: u.name });
    const ask = t('Please confirm your email address for your SELLING KH account:');
    const why = t('We send your orders, codes and links to this address. The link works for 48 hours.');
    const ignore = t("If you didn't create this account, you can ignore this email.");
    try {
      await mailer.send({ to: u.email, subject: t('Confirm your email'),
        text: `${hi}\n\n${ask}\n\n${link}\n\n${why}\n\n${ignore}`,
        html: `<p>${esc(hi)}</p><p>${esc(ask)}</p><p><a href="${link}">${esc(t('Confirm my email'))}</a></p><p>${esc(why)}</p><p>${esc(ignore)}</p>` });
      return true;
    } catch (err) {
      log(`Could not send the confirmation email: ${err.message}`);
      return false;
    }
  }
  const canResend = (userId) => {
    const row = db.prepare('SELECT sent_at FROM email_checks WHERE user_id = ?').get(userId);
    return !row || Date.now() - row.sent_at >= RESEND_AFTER;
  };
  const byToken = (token) => (/^[A-Za-z0-9_-]{43}$/.test(token)
    ? db.prepare('SELECT * FROM email_checks WHERE token_hash = ? AND expires_at > ?').get(sha256(token), Date.now()) : null);

  return { required, isVerified, markVerified, send, canResend, byToken };
}

// Pages: /verify (waiting to be confirmed), /verify/:token (the link), resend, change the address.
function registerVerify(app, { db, render, csrfToken, flash, limiter, verify, views, EMAIL_RE, requireGmail = false }) {
  const page = (req, res, extra = {}, status = 200) => res.status(status).send(render(req, 'Confirm your email',
    views.verifyEmail({ u: req.user, csrf: csrfToken(req), next: safeNext(req.query.next || req.body?.next), ...extra })));
  const safeNext = (n) => (/^\/(checkout|wallet)(\?[\w=&.%-]*)?$/.test(String(n || '')) ? String(n) : '');

  app.get('/verify', (req, res) => {
    if (!req.user) return res.redirect('/login');
    if (verify.isVerified(req.user)) return res.redirect(safeNext(req.query.next) || '/account');
    page(req, res);
  });

  app.get('/verify/:token', (req, res) => {
    const row = verify.byToken(req.params.token);
    if (!row) {
      flash(req, 'error', t('That confirmation link has expired or was already used. Log in to get a new one.'));
      return res.redirect(req.user ? '/verify' : '/login');
    }
    verify.markVerified(row.user_id);
    flash(req, 'success', t('Thank you! Your email is confirmed.'));
    res.redirect(req.user && req.user.id === row.user_id ? '/account' : '/login');
  });

  app.post('/verify/resend', limiter(10), async (req, res) => {
    if (!req.user) return res.redirect('/login');
    if (verify.isVerified(req.user)) return res.redirect('/account');
    if (!verify.canResend(req.user.id)) flash(req, 'error', t('We just sent one. Please wait a minute, and check your spam folder too.'));
    else if (await verify.send(req.user)) flash(req, 'success', t('We sent a new link to {email}.', { email: req.user.email }));
    else flash(req, 'error', t('We could not send the email right now. Please try again in a few minutes.'));
    res.redirect(`/verify${safeNext(req.body.next) ? `?next=${encodeURIComponent(safeNext(req.body.next))}` : ''}`);
  });

  // A mistyped address can be fixed here, before it is confirmed (afterwards the email is the login and stays).
  app.post('/verify/email', limiter(10), async (req, res) => {
    if (!req.user) return res.redirect('/login');
    if (verify.isVerified(req.user)) return res.redirect('/account');
    const email = String(req.body.email || '').trim().toLowerCase();
    let error = '';
    if (!EMAIL_RE.test(email) || email.length > 254) error = 'Please enter a valid email address.';
    else if (requireGmail && !email.endsWith('@gmail.com')) error = 'Please use a @gmail.com address.';
    else if (email !== req.user.email && db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) error = 'An account with this email already exists. Try logging in.';
    else if (!verify.canResend(req.user.id)) error = 'We just sent one. Please wait a minute, and check your spam folder too.';
    if (error) return page(req, res, { errors: [error], email }, 400);
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, req.user.id);
    const sent = await verify.send({ ...req.user, email });
    flash(req, sent ? 'success' : 'error', sent ? t('We sent a new link to {email}.', { email }) : t('We could not send the email right now. Please try again in a few minutes.'));
    res.redirect('/verify');
  });

  // Checkout and top-ups need a confirmed email. Browsing, the cart and the account page do not.
  app.use((req, res, next) => {
    if (!req.user || verify.isVerified(req.user)) return next();
    const gated = req.path === '/checkout' || (req.method === 'POST' && req.path === '/wallet/topup');
    if (!gated) return next();
    flash(req, 'error', t('Please confirm your email first. It takes one click.'));
    res.redirect(`/verify?next=${encodeURIComponent(req.path === '/checkout' ? '/checkout' : '/wallet')}`);
  });
}

module.exports = { createVerify, registerVerify };
