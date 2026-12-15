// The admin pages behind the bottom menu beyond Dashboard / Orders / Products:
// More, Customers, Digital Inventory, Payments, Transactions, Delivery and Activity Logs.
const { t } = require('./i18n');
const { qrSvg } = require('./khqr');
const { usd, parseUsd } = require('./money');
const { MAX_BALANCE } = require('./wallet');
const { PAYMENT_ORDER, PAYMENT_LABEL } = require('./shopData');
const { GROUPS } = require('./activity');
const { adminSections } = require('./promosViews');
const { adminViews: av } = require('./adminViews');
const numbering = require('./numbering');
const { can, permissionsOf } = require('./staff');
const { periodFor, waitingOrders, SALES, DAY } = require('./dashboard');

const LOW = 5;
const ALL_METHODS = ['khqr', ...PAYMENT_ORDER, 'manual', 'wallet'];

const LIST_PER_PAGE = 50;
const { pageOf } = require('./views');

function registerAdminExtra(app, { promos = null, db, render, csrfToken, flash, requireAdmin, tx, notFound, toId, text, settings, activity, wallet, notifier, notices, proofs, coupons, backups, khqrStatus = () => ({ auto: false, tokenError: null }), khqrTest = null, payQr = null }) {
  const qrUrls = () => payQr?.urls() || {};
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const like = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`; // % and _ typed by the admin are just letters

  app.get('/admin/more', requireAdmin, (req, res) => res.send(render(req, 'More', av.more({ user: req.user, csrf: csrfToken(req), perms: permissionsOf(req.user) }))));

  // ---------- Customers ----------
  // Each status filter is a FIXED piece of SQL; only the search words are bound as values.
  const CUSTOMER_SQL = {
    active: 'u.suspended_at IS NULL',
    suspended: 'u.suspended_at IS NOT NULL',
    buyers: 'EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id)',
    new: 'NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id)',
  };

  app.get('/admin/customers', requireAdmin, (req, res) => {
    const filters = { q: text(req.query.q).slice(0, 80), status: Object.hasOwn(CUSTOMER_SQL, text(req.query.status)) ? text(req.query.status) : '' };
    const where = ['u.is_admin = 0']; const params = [];
    if (filters.q) { where.push("(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')"); params.push(like(filters.q), like(filters.q)); }
    if (filters.status) where.push(CUSTOMER_SQL[filters.status]);
    const matching = one(`SELECT COUNT(*) AS n FROM users u WHERE ${where.join(' AND ')}`, ...params).n;
    const pages = Math.ceil(matching / LIST_PER_PAGE); const page = pageOf(req.query.page, pages);
    const customers = all(`SELECT u.id, u.name, u.email, u.created_at, u.suspended_at, u.balance_cents, u.email_verified_at,
      (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS orders,
      (SELECT COALESCE(SUM(o.total_cents), 0) FROM orders o WHERE o.user_id = u.id AND o.status IN ${SALES}) AS spent,
      (SELECT MAX(o.created_at) FROM orders o WHERE o.user_id = u.id) AS last_order
      FROM users u WHERE ${where.join(' AND ')} ORDER BY u.id DESC LIMIT ? OFFSET ?`, ...params, LIST_PER_PAGE, (page - 1) * LIST_PER_PAGE);
    const total = one('SELECT COUNT(*) AS n FROM users WHERE is_admin = 0').n;
    res.send(render(req, 'Customers', av.customers({ customers, filters, total, matching, page, pages })));
  });

  const findCustomer = (req, res) => {
    const u = toId(req.params.id) && one('SELECT * FROM users WHERE id = ? AND is_admin = 0', toId(req.params.id));
    if (!u) notFound(req, res);
    return u || null;
  };

  app.get('/admin/customers/:id', requireAdmin, (req, res) => {
    const u = findCustomer(req, res);
    if (!u) return;
    const orders = all('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 100', u.id);
    const requests = wallet.requestsOf(u.id, 10);
    const ledger = wallet.history(u.id, 30);
    const stats = one(`SELECT COUNT(*) AS orders, COALESCE(SUM(CASE WHEN status IN ${SALES} THEN total_cents ELSE 0 END), 0) AS spent,
      MAX(created_at) AS last FROM orders WHERE user_id = ?`, u.id);
    res.send(render(req, u.name, av.customer({ u, orders, stats, requests, ledger, csrf: csrfToken(req), errors: [], canBalance: can(req.user, 'balance') })));
  });

  // Suspending takes effect at once: the session loader treats a suspended account as signed out.
  app.post('/admin/customers/:id/suspend', requireAdmin, (req, res) => {
    const u = findCustomer(req, res);
    if (!u) return;
    if (!u.suspended_at) {
      tx(() => {
        db.prepare('UPDATE users SET suspended_at = ? WHERE id = ? AND is_admin = 0').run(Date.now(), u.id);
        db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ?").run(u.id);
      });
      activity.log(req.user.id, 'customer.suspended', { email: u.email });
      flash(req, 'success', t('{email} is suspended and can no longer sign in.', { email: u.email }));
    }
    res.redirect(`/admin/customers/${u.id}`);
  });

  app.post('/admin/customers/:id/reactivate', requireAdmin, (req, res) => {
    const u = findCustomer(req, res);
    if (!u) return;
    if (u.suspended_at) {
      db.prepare('UPDATE users SET suspended_at = NULL WHERE id = ? AND is_admin = 0').run(u.id);
      activity.log(req.user.id, 'customer.reactivated', { email: u.email });
      flash(req, 'success', t('{email} can sign in again.', { email: u.email }));
    }
    res.redirect(`/admin/customers/${u.id}`);
  });

  // Change a customer's balance by hand (a refund, a gift, a correction). A note is required, and it is logged.
  app.post('/admin/customers/:id/balance', requireAdmin, (req, res) => {
    const u = findCustomer(req, res);
    if (!u) return;
    const back = `/admin/customers/${u.id}`;
    const amount = parseUsd(text(req.body.amount));
    const note = text(req.body.note);
    const debit = text(req.body.type) === 'debit';
    if (!amount || amount < 1 || amount > MAX_BALANCE) { flash(req, 'error', t('Please enter an amount greater than 0, like 5.00.')); return res.redirect(back); }
    if (note.length < 3 || note.length > 120) { flash(req, 'error', t('Please write a short note (3–120 characters) saying why.')); return res.redirect(back); }
    let after = null;
    tx(() => { after = wallet.move(u.id, debit ? -amount : amount, 'adjust', { ref: note, adminId: req.user.id }); });
    if (after === null) { flash(req, 'error', t('The balance cannot go below $0.00 or over {max}.', { max: usd(MAX_BALANCE) })); return res.redirect(back); }
    activity.log(req.user.id, 'wallet.adjusted', { email: u.email, amount: `${debit ? '−' : '+'}${usd(amount)}`, note });
    flash(req, 'success', t('Balance updated. {email} now has {balance}.', { email: u.email, balance: usd(after) }));
    res.redirect(back);
  });

  // ---------- Top-up requests (approve or reject) ----------
  const topupDone = (req, res, result, request, verb) => {
    if (result.error === 'gone') flash(req, 'error', t('That top-up request no longer exists.'));
    else if (result.error === 'decided') flash(req, 'error', t('That top-up request was already decided.'));
    else if (result.error === 'limit') flash(req, 'error', t('Approving it would take the balance over {max}. Nothing was changed.', { max: usd(MAX_BALANCE) }));
    else {
      activity.log(req.user.id, verb === 'approved' ? 'topup.approved' : 'topup.rejected', { email: request.email,
        amount: usd(request.amount_cents) + (verb === 'approved' && result.bonus ? ` (+${usd(result.bonus)} bonus)` : '') });
      flash(req, 'success', verb === 'approved'
        ? t('Approved. {email} now has {balance}.', { email: request.email, balance: usd(result.balance) })
        : t('Rejected the top-up request of {email}.', { email: request.email }));
    }
    res.redirect('/admin/payments#topups');
  };
  app.post('/admin/topups/:id/approve', requireAdmin, (req, res) => {
    const id = toId(req.params.id);
    if (!id) return notFound(req, res);
    let result;
    try { tx(() => { result = wallet.approve(id, req.user.id); }); } catch (err) {
      if (err.code !== 'LIMIT') throw err;
      result = { error: 'limit' };
    }
    if (result.ok) {
      const r = result.request;
      notices.add(r.user_id, 'topup.approved', r.id, { cents: r.amount_cents + wallet.bonusFor(r.amount_cents, r.bonus_bp) });
      notifier.queue('topupdone', r.id, { via: 'web', by: req.user.name || req.user.email }); // "✅ Top-up successful" on Telegram
    }
    topupDone(req, res, result, result.request, 'approved');
  });
  app.post('/admin/topups/:id/reject', requireAdmin, (req, res) => {
    const id = toId(req.params.id);
    if (!id) return notFound(req, res);
    let result;
    tx(() => { result = wallet.reject(id, req.user.id, text(req.body.note)); });
    if (result.ok) notices.add(result.request.user_id, 'topup.rejected', result.request.id, { cents: result.request.amount_cents, note: text(req.body.note).slice(0, 200) });
    topupDone(req, res, result, result.request, 'rejected');
  });

  // ---------- Digital inventory ----------
  app.get('/admin/inventory', requireAdmin, (req, res) => {
    const now = Date.now();
    const filter = ['attention', 'expiring'].includes(req.query.show) ? req.query.show : '';
    const rows = all(`SELECT p.id, p.name, p.name_km, p.active, p.delivery_mode, p.stock, COUNT(si.id) AS total,
      COALESCE(SUM(si.id IS NOT NULL AND si.order_id IS NULL AND si.expired_at IS NULL), 0) AS free, -- a product with no items has one empty joined row: it is not an item
      COALESCE(SUM(si.order_id IS NOT NULL AND o.status = 'pending'), 0) AS reserved,
      COALESCE(SUM(si.order_id IS NOT NULL AND o.status != 'pending'), 0) AS sold,
      COALESCE(SUM(si.order_id IS NULL AND si.expired_at IS NOT NULL), 0) AS expired,
      COALESCE(SUM(si.order_id IS NULL AND si.expired_at IS NULL AND si.expires_at IS NOT NULL AND si.expires_at <= ?), 0) AS soon
      FROM products p LEFT JOIN stock_items si ON si.product_id = p.id LEFT JOIN orders o ON o.id = si.order_id
      WHERE p.is_digital = 1 GROUP BY p.id ORDER BY p.id DESC`, now + 7 * DAY)
      .map((r) => ({ ...r, available: r.delivery_mode === 'items' ? r.free : r.stock }));
    const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
    const counts = { products: rows.length, available: sum('available'), reserved: sum('reserved'), sold: sum('sold'), expired: sum('expired') };
    const shown = rows.filter((r) => (filter === 'attention' ? r.available <= LOW : filter === 'expiring' ? r.expired > 0 || r.soon > 0 : true));
    const recent = all(`SELECT si.*, p.name, p.name_km, o.status AS order_status, u.name AS customer FROM stock_items si
      JOIN products p ON p.id = si.product_id JOIN orders o ON o.id = si.order_id JOIN users u ON u.id = o.user_id
      ORDER BY si.assigned_at DESC, si.id DESC LIMIT 10`);
    res.send(render(req, 'Digital Inventory', av.inventory({ rows: shown, filter, counts, recent, soon: sum('soon') })));
  });

  // ---------- Payments ----------
  function monitor() {
    const found = all(`SELECT payment_method AS method,
      COALESCE(SUM(status IN ${SALES}), 0) AS orders,
      COALESCE(SUM(CASE WHEN status IN ${SALES} THEN total_cents ELSE 0 END), 0) AS cents,
      COALESCE(SUM(CASE WHEN status IN ${SALES} THEN fee_cents ELSE 0 END), 0) AS fees,
      COALESCE(SUM(status = 'pending'), 0) AS waiting,
      COALESCE(SUM(CASE WHEN status = 'pending' THEN total_cents ELSE 0 END), 0) AS waitingCents
      FROM orders WHERE created_at >= ? GROUP BY payment_method`, Date.now() - 30 * DAY);
    const by = new Map(found.map((r) => [r.method, r]));
    const rows = ALL_METHODS.filter((m) => PAYMENT_ORDER.includes(m) || by.has(m)).map((m) => by.get(m) || { method: m });
    const total = { orders: 0, cents: 0, fees: 0, waiting: 0, waitingCents: 0 };
    for (const r of rows) for (const k of Object.keys(total)) total[k] += r[k] || 0;
    return { rows, total };
  }

  const pendingTopups = () => wallet.pending().map((r) => ({ ...r, proof: proofs.ofTopup(r.id) }));

  // The test QR is shown while it can still be paid (and for a day after it was paid, with the result).
  const testView = async () => {
    const test = khqrTest?.currentTest();
    if (!test || (test.expires < Date.now() && !test.paidAt) || (test.paidAt && Date.now() - test.paidAt > 24 * 3600 * 1000)) return null;
    return { ...test, svg: test.paidAt ? '' : await qrSvg(test.text) };
  };
  app.get('/admin/payments', requireAdmin, async (req, res) =>
    res.send(render(req, 'Payments', av.payments({ qrs: qrUrls(), cfg: settings.payments(), monitor: monitor(), csrf: csrfToken(req), topups: pendingTopups(), expiry: settings.orderExpiry(),
      khqr: { ...settings.khqr(), ...khqrStatus(), test: await testView() } }))));

  app.post('/admin/payments/khqr/test', requireAdmin, (req, res) => {
    if (!khqrTest?.makeTest()) flash(req, 'error', t('Save your Bakong account ID first.'));
    res.redirect('/admin/payments#khqr-test');
  });
  app.post('/admin/payments/khqr/test/check', requireAdmin, async (req, res) => {
    const r = khqrTest ? await khqrTest.checkTest() : { state: 'none' };
    const say = {
      none: ['error', t('Make a test QR first.')],
      notoken: ['error', t('There is no Bakong token yet, so the shop cannot ask Bakong. Check your bank app instead.')],
      refused: ['error', t('Bakong refused the token: {error}', { error: r.error })],
      error: ['error', t('Could not ask Bakong: {error}', { error: r.error })],
      waiting: ['error', t('Bakong does not show this payment yet. Wait a few seconds after paying and press Check again.')],
      wrong: ['error', t('Bakong shows {amount} paid to {to}, not to your account. Check the Bakong account ID.', { amount: r.amount, to: r.to })],
      paid: ['success', t('It works: Bakong confirmed the test payment ({amount}). Orders paid by KHQR are now marked paid by themselves.', { amount: r.amount })],
    }[r.state];
    if (r.state === 'paid') activity.log(req.user.id, 'khqr.test_paid', { amount: r.amount });
    flash(req, say[0], say[1]);
    res.redirect('/admin/payments#khqr-test');
  });

  app.post('/admin/payments/khqr', requireAdmin, (req, res) => {
    const result = settings.saveKhqr(req.body);
    if (result.errors) {
      return res.status(400).send(render(req, 'Payments', av.payments({ qrs: qrUrls(), cfg: settings.payments(), monitor: monitor(), csrf: csrfToken(req),
        topups: pendingTopups(), expiry: settings.orderExpiry(), khqr: { ...result.values, ...khqrStatus() }, khqrErrors: result.errors.map((e) => t(e)) })));
    }
    if (result.changed) activity.log(req.user.id, 'khqr.settings', { state: result.khqr.enabled ? `on, ${result.khqr.accountId}${result.khqr.accountInfo ? ` (${result.khqr.bank || 'account'} …${result.khqr.accountInfo.slice(-3)})` : ''}, ${result.khqr.currency}` : 'off' });
    flash(req, 'success', t('Saved.'));
    res.redirect('/admin/payments#khqr');
  });

  app.post('/admin/payments/expiry', requireAdmin, (req, res) => {
    const result = settings.saveOrderExpiry(req.body);
    if (result.errors) {
      return res.status(400).send(render(req, 'Payments', av.payments({ qrs: qrUrls(), cfg: settings.payments(), monitor: monitor(), csrf: csrfToken(req),
        topups: pendingTopups(), khqr: { ...settings.khqr(), ...khqrStatus() }, expiry: result.values, expiryErrors: result.errors.map((e) => t(e)) })));
    }
    if (result.changed) activity.log(req.user.id, 'orders.expiry', { state: result.expiry.enabled ? `on, ${result.expiry.hours} h` : 'off' });
    flash(req, 'success', t('Saved.'));
    res.redirect('/admin/payments');
  });

  app.post('/admin/payments', requireAdmin, (req, res) => {
    const badQr = payQr?.check(req);
    const result = badQr ? { errors: [{ key: badQr }], values: null } : settings.savePayments(req.body);
    if (result.errors) {
      const errors = result.errors.map((e) => t(e.key, e.method ? { method: t(PAYMENT_LABEL[e.method]) } : undefined));
      return res.status(400).send(render(req, 'Payments', av.payments({ qrs: qrUrls(),
        cfg: settings.payments(), values: result.values, errors, monitor: monitor(), csrf: csrfToken(req), topups: pendingTopups(), expiry: settings.orderExpiry(), khqr: { ...settings.khqr(), ...khqrStatus() } })));
    }
    const qrChanged = payQr ? payQr.apply(req).map((m) => `${m} QR`) : [];
    const changed = [...result.changed, ...qrChanged];
    if (changed.length) activity.log(req.user.id, 'payment.settings', { methods: changed });
    flash(req, 'success', t('Payment settings saved.'));
    res.redirect('/admin/payments');
  });

  // ---------- Notifications: Telegram alerts ----------
  const notifyPage = (req, res, extra = {}, status = 200) => {
    const alerted = all(`SELECT p.id, p.name, p.name_km, p.stock, a.level, a.notified_at FROM stock_alerts a JOIN products p ON p.id = a.product_id ORDER BY a.notified_at DESC LIMIT 20`);
    res.status(status).send(render(req, 'Notifications', av.notifications({
      configured: notifier.configured, chatId: notifier.chatId, cfg: settings.notifications(), last: notifier.last(), alerted, csrf: csrfToken(req), ...extra })));
  };
  app.get('/admin/notifications', requireAdmin, (req, res) => notifyPage(req, res));

  app.post('/admin/notifications', requireAdmin, (req, res) => {
    const before = settings.notifications();
    const r = settings.saveNotifications(req.body);
    if (r.errors) return notifyPage(req, res, { cfg: before, values: r.values, errors: r.errors }, 400);
    const after = settings.notifications();
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      const on = (v) => (v ? 'on' : 'off');
      activity.log(req.user.id, 'notify.settings', { state: `stock ${after.enabled ? `on, low at ${after.threshold}` : 'off'}; orders ${on(after.orders)}; top-ups ${on(after.topups)}; stock added ${on(after.restock)}; price ${on(after.price)}; daily summary ${after.daily ? `at ${after.dailyHour}:00` : 'off'}; shop health ${on(after.health)}` });
    }
    flash(req, 'success', t('Saved.'));
    notifier.scan(); // a new level may already apply to some products
    res.redirect('/admin/notifications');
  });

  app.post('/admin/notifications/test', requireAdmin, async (req, res) => {
    if (!notifier.configured) { flash(req, 'error', t('Telegram is not set up yet. Follow the steps on this page.')); return res.redirect('/admin/notifications'); }
    const r = await notifier.testMessage();
    flash(req, r.ok ? 'success' : 'error', r.ok ? t('Test message sent. Look in your Telegram chat.') : t('Telegram refused the message: {error}', { error: r.error }));
    res.redirect('/admin/notifications');
  });

  app.post('/admin/notifications/summary', requireAdmin, async (req, res) => {
    if (!notifier.configured) { flash(req, 'error', t('Telegram is not set up yet. Follow the steps on this page.')); return res.redirect('/admin/notifications'); }
    const r = await notifier.sendSummary();
    flash(req, r.ok ? 'success' : 'error', r.ok ? t("Today's summary was sent to Telegram.") : t('Telegram refused the message: {error}', { error: r.error }));
    res.redirect('/admin/notifications');
  });

  app.post('/admin/notifications/report', requireAdmin, async (req, res) => {
    if (!notifier.configured) { flash(req, 'error', t('Telegram is not set up yet. Follow the steps on this page.')); return res.redirect('/admin/notifications'); }
    const r = await notifier.report();
    flash(req, r.ok ? 'success' : 'error', r.ok ? t('Report sent: {n} products are low or out.', { n: r.count }) : t('Telegram refused the message: {error}', { error: r.error }));
    res.redirect('/admin/notifications');
  });

  // ---------- Promotions: the lifetime top-up bonus, and coupon codes ----------
  // Flash sales, bundles, member levels and invite rewards are on the same page (promosViews.js; their routes are in promosRoutes.js).
  const promoPage = (req, res, extra = {}, status = 200) => {
    const csrf = csrfToken(req);
    const more = promos ? adminSections({ sales: promos.sales(), bundles: promos.bundles(), loyalty: promos.loyalty(), referral: promos.referral(), csrf,
      products: db.prepare('SELECT id, name, name_km, price_cents FROM products WHERE active = 1 ORDER BY name').all(), ...(extra.promo || {}) }) : '';
    return res.status(status).send(render(req, 'Promotions & Coupons', av.promotions({ bonus: settings.topupBonus(), coupons: coupons.list(), csrf, more, ...extra })));
  };
  app.locals.promoPage = promoPage;
  app.get('/admin/promotions', requireAdmin, (req, res) => promoPage(req, res));

  app.post('/admin/promotions', requireAdmin, (req, res) => {
    const r = settings.saveTopupBonus(req.body);
    if (r.errors) return promoPage(req, res, { values: r.values, errors: r.errors }, 400);
    if (r.changed) activity.log(req.user.id, 'promo.topup_bonus', { state: r.bonus.enabled ? `${r.bonus.pct}%` : 'off' });
    flash(req, 'success', r.bonus.enabled ? t('Saved. Every top-up now gets {pct}% extra.', { pct: r.bonus.pct }) : t('Saved. The top-up bonus is turned off.'));
    res.redirect('/admin/promotions');
  });

  app.post('/admin/promotions/coupons', requireAdmin, (req, res) => {
    const r = coupons.read(req.body);
    if (r.errors) return promoPage(req, res, { couponValues: r.values, couponErrors: r.errors }, 400);
    coupons.create(r.row);
    activity.log(req.user.id, 'coupon.created', { code: r.row.code });
    flash(req, 'success', t('Coupon {code} created. Customers can use it at checkout now.', { code: r.row.code }));
    res.redirect('/admin/promotions#coupons');
  });
  app.post('/admin/promotions/coupons/:id/:action', requireAdmin, (req, res) => {
    const c = toId(req.params.id) && coupons.one(toId(req.params.id));
    const action = req.params.action;
    if (!c || !['on', 'off', 'delete'].includes(action)) return notFound(req, res);
    if (action === 'delete') {
      if (coupons.remove(c.id)) { activity.log(req.user.id, 'coupon.deleted', { code: c.code }); flash(req, 'success', t('Coupon {code} deleted.', { code: c.code })); }
      else flash(req, 'error', t('Coupon {code} was used on orders, so it can only be turned off.', { code: c.code }));
    } else {
      coupons.setActive(c.id, action === 'on');
      activity.log(req.user.id, action === 'on' ? 'coupon.on' : 'coupon.off', { code: c.code });
      flash(req, 'success', action === 'on' ? t('Coupon {code} is on.', { code: c.code }) : t('Coupon {code} is off. Customers can no longer use it.', { code: c.code }));
    }
    res.redirect('/admin/promotions#coupons');
  });

  // ---------- Backups (Owners only: a backup holds every customer's data) ----------
  app.get('/admin/backups', requireAdmin, (req, res) =>
    res.send(render(req, 'Backups', av.backups({ s: backups.status(), csrf: csrfToken(req) }))));
  app.post('/admin/backups/run', requireAdmin, async (req, res) => {
    const r = await backups.runNow('by hand');
    if (!r.ok) flash(req, 'error', t('The backup failed: {error}', { error: r.error }));
    else if (r.sent && !r.sent.ok) flash(req, 'error', t('Saved on this computer, but not sent to Telegram: {error}', { error: r.sent.error }));
    else flash(req, 'success', r.sent ? t('Backup saved, and a locked copy was sent to Telegram.') : t('Backup saved on this computer.'));
    activity.log(req.user.id, 'backup.run', {});
    res.redirect('/admin/backups');
  });

  // ---------- Sequence: how order numbers and top-up references look ----------
  const settingsValues = () => { const n = numbering.get(); return { orderPrefix: n.orderPrefix, digits: String(n.orderDigits), topup: n.topupPrefix }; };
  app.get('/admin/settings', requireAdmin, (req, res) => res.redirect('/admin/sequence')); // the page used to be called Settings
  app.get('/admin/sequence', requireAdmin, (req, res) =>
    res.send(render(req, 'Sequence', av.sequence({ values: settingsValues(), csrf: csrfToken(req) }))));

  app.post('/admin/sequence', requireAdmin, (req, res) => {
    const result = settings.saveNumbering(req.body);
    if (result.errors) {
      return res.status(400).send(render(req, 'Sequence', av.sequence({ values: result.values, errors: result.errors, csrf: csrfToken(req) })));
    }
    if (result.changed) activity.log(req.user.id, 'settings.numbering', { example: numbering.orderNo(42), topup: `${numbering.topupPrefix()}7K3QX2` });
    flash(req, 'success', t('Sequence saved. Orders are now numbered like {example}.', { example: numbering.orderNo(42) }));
    res.redirect('/admin/sequence');
  });

  // ---------- Transactions (read-only) ----------
  app.get('/admin/transactions', requireAdmin, (req, res) => {
    const range = ['today', '7d', '30d', 'month'].includes(req.query.range) ? req.query.range : '';
    const method = ALL_METHODS.includes(req.query.method) ? req.query.method : '';
    const where = [`o.status IN ${SALES}`]; const params = [];
    if (range) { where.push('COALESCE(o.paid_at, o.created_at) >= ?'); params.push(periodFor(range).from); }
    if (method) { where.push('o.payment_method = ?'); params.push(method); }
    const clause = where.join(' AND ');
    const totals = one(`SELECT COUNT(*) AS orders, COALESCE(SUM(o.total_cents), 0) AS cents, COALESCE(SUM(o.fee_cents), 0) AS fees FROM orders o WHERE ${clause}`, ...params);
    const pages = Math.ceil(totals.orders / LIST_PER_PAGE); const page = pageOf(req.query.page, pages);
    const rows = all(`SELECT o.*, a.email AS checked_by FROM orders o LEFT JOIN users a ON a.id = o.paid_by WHERE ${clause}
      ORDER BY COALESCE(o.paid_at, o.created_at) DESC, o.id DESC LIMIT ? OFFSET ?`, ...params, LIST_PER_PAGE, (page - 1) * LIST_PER_PAGE);
    res.send(render(req, 'Transactions', av.transactions({ rows, totals, filters: { range, method }, methods: ALL_METHODS, page, pages })));
  });

  // ---------- Delivery ----------
  app.get('/admin/delivery', requireAdmin, (req, res) => {
    const kind = ['send', 'ship'].includes(req.query.kind) ? req.query.kind : '';
    const d = waitingOrders(db, { kind });
    const totals = { send: waitingOrders(db, { kind: 'send' }).count, ship: waitingOrders(db, { kind: 'ship' }).count,
      auto: one(`SELECT COUNT(DISTINCT o.id) AS n FROM orders o JOIN stock_items s ON s.order_id = o.id
        WHERE o.status IN ${SALES} AND COALESCE(o.paid_at, o.created_at) >= ?`, Date.now() - 30 * DAY).n };
    res.send(render(req, 'Delivery', av.delivery({ d, kind, totals })));
  });

  // ---------- Activity logs (read-only) ----------
  app.get('/admin/activity', requireAdmin, (req, res) => {
    const group = text(req.query.group);
    res.send(render(req, 'Activity Logs', av.activity({ rows: activity.list({ group }), group: Object.hasOwn(GROUPS, group) ? group : '' })));
  });
}

module.exports = { registerAdminExtra };
