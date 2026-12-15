// The last admin pages: Refunds, Reports & Analytics, and Customer chat (the Telegram button customers see).
const { t } = require('./i18n');
const { SALES, TZ } = require('./dashboard');
const bv = require('./backofficeViews');

// A Telegram username: 5–32 letters, digits or _, starting with a letter. Kept without the @.
const USERNAME = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
const CHAT_KEY = 'shop.chat';

// The shop's Telegram username for the chat button, or '' when it is not set.
function createChat(db) {
  const get = db.prepare('SELECT value FROM settings WHERE key = ?');
  const put = db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  const username = () => { const v = get.get(CHAT_KEY)?.value || ''; return USERNAME.test(v) ? v : ''; };
  // Accepts "@name", "name", "t.me/name" or "https://t.me/name". Empty turns the button off.
  function save(raw) {
    const v = String(raw ?? '').trim().replace(/^(https?:\/\/)?(www\.)?t(elegram)?\.me\//i, '').replace(/^@/, '').replace(/\/+$/, '');
    if (v && !USERNAME.test(v)) return { error: 'Please enter a Telegram username like @sellingkh (5 to 32 letters, numbers or _).' };
    put.run(CHAT_KEY, v, Date.now());
    return { ok: true, username: v };
  }
  return { username, save };
}

// The first moment of a month in Cambodia time, `back` months before the month of `now`.
function monthStart(now, back = 0) {
  const d = new Date(now + TZ);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1) - TZ;
}

// Twelve months of numbers, newest first, plus the year's best products and how customers paid.
function buildReport(db, now = Date.now()) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const months = [];
  for (let back = 0; back < 12; back++) {
    const from = monthStart(now, back); const to = monthStart(now, back - 1);
    const o = one(`SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents), 0) AS sales, COALESCE(SUM(fee_cents), 0) AS fees,
      COALESCE(SUM(discount_cents + bundle_cents + loyalty_cents), 0) AS discounts FROM orders WHERE status IN ${SALES} AND created_at >= ? AND created_at < ?`, from, to);
    // Same rule as the Dashboard: what products sold for, minus what they cost you, payment fees and discounts.
    const gross = one(`SELECT COALESCE(SUM(oi.qty * (oi.unit_price_cents - COALESCE(oi.cost_cents, 0))), 0) AS g
      FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status IN ${SALES} AND o.created_at >= ? AND o.created_at < ?`, from, to).g;
    const refunds = one(`SELECT COUNT(*) AS n, COALESCE(SUM(refund_cents), 0) AS cents FROM orders
      WHERE status = 'cancelled' AND refund_cents > 0 AND created_at >= ? AND created_at < ?`, from, to);
    const customers = one('SELECT COUNT(*) AS n FROM users WHERE is_admin = 0 AND created_at >= ? AND created_at < ?', from, to).n;
    months.push({ from, ...o, profit: gross - o.fees - o.discounts, refunds: refunds.cents, refundCount: refunds.n, customers });
  }
  const from = monthStart(now, 11);
  const sum = (k) => months.reduce((n, m) => n + m[k], 0);
  const total = { orders: sum('orders'), sales: sum('sales'), discounts: sum('discounts'), fees: sum('fees'), profit: sum('profit'),
    refunds: sum('refunds'), refundCount: sum('refundCount'), customers: sum('customers') };
  const products = all(`SELECT oi.name, oi.name_km, SUM(oi.qty) AS units, SUM(oi.qty * oi.unit_price_cents) AS cents,
      SUM(oi.qty * (oi.unit_price_cents - COALESCE(oi.cost_cents, 0))) AS gross, MAX(oi.cost_cents IS NULL) AS nocost
    FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status IN ${SALES} AND o.created_at >= ?
    GROUP BY COALESCE(oi.product_id, 'n' || oi.name) ORDER BY cents DESC, units DESC, oi.name LIMIT 10`, from);
  const methods = all(`SELECT payment_method AS method, COUNT(*) AS orders, SUM(total_cents) AS cents FROM orders
    WHERE status IN ${SALES} AND created_at >= ? GROUP BY payment_method ORDER BY cents DESC`, from);
  return { months, total, products, methods };
}

function registerBackoffice(app, { db, render, csrfToken, flash, requireAdmin, text, activity, chat }) {
  // ---------- Refunds: cancelled orders that had been paid ----------
  app.get('/admin/refunds', requireAdmin, (req, res) => {
    const rows = db.prepare(`SELECT o.*, u.email FROM orders o LEFT JOIN users u ON u.id = o.user_id
      WHERE o.status = 'cancelled' AND (o.paid_at IS NOT NULL OR o.refund_cents > 0) ORDER BY o.id DESC LIMIT 200`).all();
    const month = monthStart(Date.now());
    const sums = db.prepare(`SELECT COALESCE(SUM(refund_cents), 0) AS cents, COUNT(*) AS n FROM orders
      WHERE status = 'cancelled' AND refund_cents > 0 AND created_at >= ?`);
    res.send(render(req, 'Refunds', bv.refunds({ rows, thisMonth: sums.get(month), allTime: sums.get(0) })));
  });

  // ---------- Reports & Analytics ----------
  app.get('/admin/reports', requireAdmin, (req, res) => {
    res.send(render(req, 'Reports & Analytics', bv.reports({ report: buildReport(db) })));
  });

  app.get('/admin/reports.csv', requireAdmin, (req, res) => {
    const { months, total } = buildReport(db);
    const money = (c) => (c / 100).toFixed(2);
    const label = (ms) => new Date(ms + TZ).toISOString().slice(0, 7);
    const head = ['Month', 'Paid orders', 'Sales USD', 'Discounts USD', 'Payment fees USD', 'Net profit USD', 'Refunds USD', 'New customers'];
    const row = (name, m) => [name, m.orders, money(m.sales), money(m.discounts), money(m.fees), money(m.profit), money(m.refunds), m.customers].join(',');
    activity.log(req.user.id, 'reports.export', {});
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="report-${label(Date.now())}.csv"`, 'Cache-Control': 'no-store' });
    res.send(`﻿${[head.join(','), ...months.map((m) => row(label(m.from), m)), row('Total', total)].join('\r\n')}\r\n`);
  });

  // ---------- Customer chat: the Telegram button on every shop page ----------
  const supportPage = (req, extra = {}) => render(req, 'Customer chat', bv.support({ username: chat.username(), csrf: csrfToken(req), ...extra }));
  app.get('/admin/support', requireAdmin, (req, res) => res.send(supportPage(req)));
  app.post('/admin/support', requireAdmin, (req, res) => {
    const before = chat.username();
    const r = chat.save(text(req.body.username).slice(0, 80));
    if (r.error) return res.status(400).send(supportPage(req, { value: text(req.body.username).slice(0, 80), error: t(r.error) }));
    if (r.username !== before) activity.log(req.user.id, 'support.chat', { state: r.username ? `@${r.username}` : 'off' });
    flash(req, 'success', r.username ? t('Saved. Customers now see the Telegram chat button.') : t('Saved. The chat button is turned off.'));
    res.redirect('/admin/support');
  });
}

module.exports = { registerBackoffice, createChat, buildReport, monthStart };
