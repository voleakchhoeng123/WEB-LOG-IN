// The customer's own pages: Account (profile, password) and Balance (top-up requests and history).
const bcrypt = require('bcryptjs');
const { t } = require('./i18n');
const { usd, parseUsd } = require('./money');
const { PROVINCES, PAYMENT_ORDER, PAYMENT_LABEL } = require('./shopData');
const { normalizePhone } = require('./phone');
const { accountViews: av } = require('./accountViews');
const { MIN_TOPUP, MAX_TOPUP, MAX_BALANCE, MAX_WAITING } = require('./wallet');
const { SALES } = require('./dashboard');
const { sniff } = require('./proofs');
const { qrSvg } = require('./khqr');

const text = (v) => String(v ?? '').trim();

function registerAccount(app, { db, render, csrfToken, flash, limiter, requireUser, notAdmin, tx, settings, wallet, rate, notifier, notices, proofs, khqrPay, payQr = null, bcryptRounds = 12 }) {
  const me = (req) => db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id); // fresh copy (balance changes)
  const valuesOf = (u) => ({ name: u.name, phone: u.phone || '', contact: u.contact || '', province: u.province || '', address: u.address || '' });
  const stats = (id) => db.prepare(`SELECT COUNT(*) AS orders, COALESCE(SUM(CASE WHEN status IN ${SALES} THEN total_cents ELSE 0 END), 0) AS spent,
    MAX(created_at) AS last FROM orders WHERE user_id = ?`).get(id);

  // Member level and the invite link (promos.js).
  const promoCards = (req, u) => {
    const promos = app.locals.promos;
    if (!promos) return {};
    const ref = promos.referral();
    const code = ref.enabled ? promos.codeOf(u.id) : null;
    const n = promos.invited(u.id);
    return { member: promos.memberOf(u.id), invite: code ? { enabled: true, cents: ref.cents, url: `${req.protocol}://${req.get('host')}/r/${code}`, n: n.n, paid: n.paid } : null };
  };
  const page = (req, res, extra = {}, status = 200) => {
    const u = me(req);
    const updates = notices.list(u.id).map((n) => ({ text: notices.sentence(n), href: notices.linkOf(n), at: n.created_at, fresh: !n.read_at }));
    notices.markAllRead(u.id); // shown now (after reading the list, so this visit still marks which ones are new)
    res.status(status).send(render(req, 'Account', av.account({ u, updates, stats: stats(u.id), values: valuesOf(u), csrf: csrfToken(req), rate, telegramOn: notifier.configured, ...promoCards(req, u), ...extra })));
  };

  app.get('/account', requireUser, notAdmin, (req, res) => page(req, res));

  app.post('/account', requireUser, notAdmin, (req, res) => {
    const v = { name: text(req.body.name), phone: text(req.body.phone), contact: text(req.body.contact), province: text(req.body.province), address: text(req.body.address) };
    const errors = [];
    if (!v.name || v.name.length > 80) errors.push('Please enter your full name (up to 80 characters).');
    const phone = v.phone ? normalizePhone(v.phone) : '';
    if (v.phone && !phone) errors.push('Please enter a valid Cambodian phone number, like 012 345 678.');
    if (v.contact.length > 100) errors.push('Your contact is too long (100 characters at most).');
    if (v.province && !PROVINCES.includes(v.province)) errors.push('Please choose your province or city.');
    if (v.address.length > 300) errors.push('Your address is too long (300 characters at most).');
    if (errors.length) return page(req, res, { values: v, errors }, 400);
    db.prepare('UPDATE users SET name = ?, phone = ?, contact = ?, province = ?, address = ? WHERE id = ?')
      .run(v.name, phone || null, v.contact || null, v.province || null, v.address || null, req.user.id);
    flash(req, 'success', t('Your details were saved.'));
    res.redirect('/account');
  });

  app.post('/account/password', limiter(10), requireUser, notAdmin, async (req, res) => {
    const u = me(req);
    const current = String(req.body.current || '');
    const next = String(req.body.password || '');
    const confirm = String(req.body.confirm || '');
    const errors = [];
    if (!u.password_hash) return res.redirect('/account'); // Google-only accounts have no password to change
    if (!(await bcrypt.compare(current, u.password_hash))) errors.push('Your current password is not correct.');
    if (next.length < 8) errors.push('Password must be at least 8 characters.');
    if (next.length > 72) errors.push('Password must be 72 characters or fewer.');
    if (next !== confirm) errors.push('Passwords do not match.');
    if (errors.length) return page(req, res, { pwErrors: errors }, 400);
    const hash = await bcrypt.hash(next, bcryptRounds);
    tx(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, u.id);
      db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ? AND sid != ?").run(u.id, req.sessionID); // other devices must log in again
    });
    flash(req, 'success', t('Your password was changed.'));
    res.redirect('/account');
  });

  // ---------- Balance ----------
  // Methods a customer can send money with: the online ones the shop has switched on (cash makes no sense here).
  const topupMethods = () => {
    const cfg = settings.payments();
    const online = [...(settings.khqr().enabled ? [{ method: 'khqr', account: '' }] : []), // KHQR first: credited by itself
      ...PAYMENT_ORDER.filter((m) => m !== 'cod' && cfg[m].enabled).map((m) => ({ method: m, account: cfg[m].account, qr: payQr?.urls()[m] || '' }))];
    // No account set up yet: the customer still asks for a top-up, and the shop messages them the payment details.
    return online.length ? online : [{ method: 'manual', account: '' }];
  };
  const limits = { min: MIN_TOPUP, max: MAX_TOPUP };
  // A top-up asked for from checkout leads back there once it is credited, while the cart still has something in it.
  const CART_READY_FOR = 30 * 60 * 1000;
  const cartWaiting = (req) => Object.keys(req.session.cart || {}).length > 0;

  // Quick amounts in cents. One is marked as the recommended choice.
  const PRESETS = [500, 1000, 2000, 5000];
  const RECOMMENDED = 1000;

  const walletPage = async (req, res, extra = {}, status = 200) => {
    const u = me(req);
    notices.markTopupsRead(u.id);
    // Waiting KHQR top-ups get their QR code (a fresh one if the last ran out), and Bakong is asked once.
    const qrs = {};
    for (const r of wallet.requestsOf(u.id).filter((x) => x.status === 'pending' && x.method === 'khqr' && !x.khqr_problem)) {
      const now = await khqrPay.check('topup', khqrPay.ensure('topup', khqrPay.one('topup', r.id)));
      if (now.status === 'pending' && now.khqr) qrs[r.id] = { svg: await qrSvg(now.khqr), expires: now.khqr_expires, riel: now.khqr_riel, auto: khqrPay.auto };
    }
    const accounts = topupMethods();
    const manualOnly = accounts.length === 1 && accounts[0].method === 'manual';
    const cartReady = cartWaiting(req) && !!db.prepare(`SELECT 1 FROM topup_requests WHERE user_id = ? AND for_cart = 1 AND status = 'approved'
      AND decided_at > ?`).get(u.id, Date.now() - CART_READY_FOR);
    const values = { ...(manualOnly ? { reference: u.contact || u.phone || '' } : {}), ...(extra.values || {}) };
    res.status(status).send(render(req, 'Account balance', av.wallet({
      u, methods: accounts.map((a) => a.method), accounts, manualOnly, requests: wallet.requestsOf(u.id).map((r) => ({ ...r, proof: proofs.ofTopup(r.id), qr: qrs[r.id] || null })), ledger: wallet.history(u.id),
      csrf: csrfToken(req), rate, waiting: wallet.waitingCount(u.id), limits, presets: PRESETS, recommended: RECOMMENDED, refCode: wallet.newReference(), bonus: settings.topupBonus(), cartReady, khqrAuto: !!(khqrPay && khqrPay.auto), ...extra, values })));
  };

  // /wallet?amount=8.00&for=cart comes from checkout ("Not enough · Top up"): the amount is filled in for the customer.
  app.get('/wallet', requireUser, notAdmin, async (req, res) => {
    const cents = parseUsd(text(req.query.amount));
    const ok = cents !== null && cents >= MIN_TOPUP && cents <= MAX_TOPUP;
    await walletPage(req, res, ok ? { values: { amount: (cents / 100).toFixed(2) }, forCart: req.query.for === 'cart', suggested: cents } : {});
  });

  app.post('/wallet/topup', limiter(20), requireUser, notAdmin, async (req, res) => {
    const v = { amount: text(req.body.amount), method: text(req.body.method), reference: text(req.body.reference) };
    const methods = topupMethods().map((a) => a.method);
    // One unpaid QR at a time: pressing "Get my QR code" again (or twice) goes back to the QR already waiting.
    const unpaidQr = v.method === 'khqr' && db.prepare(`SELECT id FROM topup_requests WHERE user_id = ? AND method = 'khqr' AND status = 'pending'
      AND khqr_problem IS NULL ORDER BY id DESC LIMIT 1`).get(req.user.id);
    if (unpaidQr) {
      flash(req, 'error', t('You already have a QR code waiting. Pay it, or cancel it to make a new one.'));
      return res.redirect(`/wallet#pay-${unpaidQr.id}`);
    }
    if (v.method === 'khqr') v.reference = wallet.newReference(); // the QR carries its own reference
    if (!v.reference && v.method !== 'manual') v.reference = wallet.newReference(); // the customer did not type one (or has no script): make one
    const cents = parseUsd(v.amount);
    const errors = [];
    if (cents === null || cents < MIN_TOPUP || cents > MAX_TOPUP) errors.push(t('Please enter an amount from {min} to {max}.', { min: usd(MIN_TOPUP), max: usd(MAX_TOPUP) }));
    if (!methods.includes(v.method)) errors.push('Please choose how you sent the money.');
    if (v.reference.length < 3 || v.reference.length > 100) {
      errors.push(v.method === 'manual' ? 'Please tell us how to reach you: your Telegram username or phone number (3–100 characters).'
        : 'Please enter the transaction ID or the name on your payment (3–100 characters).');
    }
    const bonusBp = settings.topupBonus().bp;
    if (!errors.length && wallet.balance(req.user.id) + cents + wallet.bonusFor(cents, bonusBp) > MAX_BALANCE) errors.push(t('That would take your balance over {max}.', { max: usd(MAX_BALANCE) }));
    if (!errors.length && wallet.waitingCount(req.user.id) >= MAX_WAITING) errors.push(t('You already have {n} top-up requests waiting. Please wait for the shop to confirm them.', { n: MAX_WAITING }));
    if (req.file && !sniff(req.file.buffer)) errors.push('Please choose a picture (JPG, PNG or WebP).');
    if (errors.length) return await walletPage(req, res, { values: v, errors }, 400);
    const requestId = wallet.addRequest(req.user.id, cents, v.method, v.reference, bonusBp);
    if (req.body.for === 'cart') db.prepare('UPDATE topup_requests SET for_cart = 1 WHERE id = ?').run(requestId);
    if (req.file) proofs.save({ userId: req.user.id, topupId: requestId, file: req.file }); // the screenshot is optional
    if (v.method === 'khqr') khqrPay.ensure('topup', khqrPay.one('topup', requestId)); // the QR (and riel amount) first
    notifier.queue('topup', requestId); // the shop hears about every top-up straight away (KHQR ones again once Bakong confirms)
    if (v.method === 'khqr') { // the customer scans the QR now; it is credited by itself once Bakong confirms the payment
      flash(req, 'success', t('Scan the QR code below with your bank app. Your balance is updated as soon as you pay.'));
      return res.redirect(`/wallet#pay-${requestId}`);
    }
    flash(req, 'success', t('Thank you! Your top-up request was sent. Your balance is updated once the shop confirms the payment.'));
    res.redirect('/wallet');
  });

  // The balance page asks this every few seconds while a KHQR code is on screen.
  app.get('/wallet/requests/:id/payment-status', requireUser, notAdmin, async (req, res) => {
    const id = Number(req.params.id);
    let r = Number.isSafeInteger(id) && id > 0 && khqrPay.one('topup', id);
    if (!r || r.user_id !== req.user.id) return res.status(404).json({ error: 'not found' });
    r = await khqrPay.check('topup', r);
    // Credited, and it was for the cart: the page goes straight back to checkout, with the balance ready to use.
    const next = r.status === 'approved' && r.for_cart && cartWaiting(req) ? '/checkout' : undefined;
    if (next && !req.session.cartReadyShown?.includes(r.id)) {
      req.session.cartReadyShown = [...(req.session.cartReadyShown || []).slice(-9), r.id];
      flash(req, 'success', t('Your top-up is in. Check your order and press Confirm to pay with your balance.'));
    }
    res.set('Cache-Control', 'no-store').json({ status: r.status, expired: r.status === 'pending' && !!r.khqr_expires && r.khqr_expires <= Date.now(), next });
  });

  // A request that is still waiting can be withdrawn by its owner (for example after a typo).
  app.post('/wallet/requests/:id/cancel', requireUser, notAdmin, (req, res) => {
    const id = Number(req.params.id);
    const changed = Number.isSafeInteger(id) && id > 0 && db.prepare("UPDATE topup_requests SET status = 'cancelled', decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'")
      .run(Date.now(), id, req.user.id).changes === 1;
    flash(req, changed ? 'success' : 'error', changed ? t('Your top-up request was cancelled.') : t('That request can no longer be cancelled.'));
    res.redirect('/wallet');
  });
}

module.exports = { registerAccount };
