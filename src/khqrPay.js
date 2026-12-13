// Paying by Bakong KHQR, for orders and for balance top-ups: making the QR codes, asking Bakong whether they were paid,
// and acting on the answer. Anything that does not add up (wrong amount, wrong account, a refused token) is never
// accepted automatically: it is flagged for the shop and reported on Telegram.
const { buildKhqr, md5, createBakong, QR_TTL } = require('./khqr');
const { orderNo } = require('./numbering');
const { usd } = require('./money');

const KINDS = {
  order: { table: 'orders', method: 'payment_method', cents: 'total_cents', bill: (r) => orderNo(r.id) },
  topup: { table: 'topup_requests', method: 'method', cents: 'amount_cents', bill: (r) => r.reference },
};
const TOKEN_ALERT_EVERY = 6 * 3600 * 1000;   // a refused token is reported again at most every 6 hours
const GIVE_UP_AFTER = 60 * 60 * 1000;        // a top-up QR nobody paid is closed an hour after it ran out

function createKhqrPay({ db, settings, bakongCfg = {}, notifier, notices, activity, tx, wallet, readyOf = () => false, log = (m) => console.error(m) }) {
  const bakong = createBakong({ ...bakongCfg, log });
  let tokenError = null; let tokenAlertAt = 0;

  const one = (kind, id) => db.prepare(`SELECT * FROM ${KINDS[kind].table} WHERE id = ?`).get(id);
  const waiting = (kind, r) => !!r && r[KINDS[kind].method] === 'khqr' && r.status === 'pending';

  // Gives a waiting row a QR code, or a fresh one when the last has run out. Returns the row as it is now.
  function ensure(kind, r, now = Date.now()) {
    const cfg = settings.khqr();
    if (!waiting(kind, r) || !cfg.accountId) return r;
    if (r.khqr && r.khqr_expires > now + 30 * 1000) return r;
    const text = buildKhqr({ accountId: cfg.accountId, name: cfg.name, city: cfg.city, cents: r[KINDS[kind].cents], bill: KINDS[kind].bill(r), now });
    db.prepare(`UPDATE ${KINDS[kind].table} SET khqr = ?, khqr_md5 = ?, khqr_expires = ?, khqr_checked_at = NULL WHERE id = ?`).run(text, md5(text), now + QR_TTL, r.id);
    return one(kind, r.id);
  }

  const label = (kind, r) => (kind === 'order' ? `order ${orderNo(r.id)}` : `top-up request #${r.id}`);
  // Flags a payment the shop must look at (once), and tells the shop on Telegram.
  function problem(kind, r, why) {
    if (db.prepare(`UPDATE ${KINDS[kind].table} SET khqr_problem = ? WHERE id = ? AND khqr_problem IS NULL`).run(why, r.id).changes !== 1) return;
    activity.log(null, 'khqr.problem', { what: label(kind, r), why });
    notifier.queue(kind === 'order' ? 'khqrproblem' : 'topupproblem', r.id, { why });
    log(`KHQR ${label(kind, r)}: ${why}`);
  }

  // Bakong says the QR was paid. Accept it only if the money went to our account, in dollars, for the full amount.
  function confirm(kind, r, paid) {
    const cfg = settings.khqr();
    const want = r[KINDS[kind].cents];
    const got = Math.round(Number(paid.amount) * 100);
    const currency = String(paid.currency || 'USD').toUpperCase();
    if (paid.toAccountId && paid.toAccountId !== cfg.accountId) return problem(kind, r, `Bakong shows it was paid to ${paid.toAccountId}, not to ${cfg.accountId}.`), false;
    if (currency !== 'USD' || got !== want) return problem(kind, r, `Bakong shows ${paid.amount} ${currency}, but ${usd(want)} was due.`), false;
    const hash = String(paid.hash || '').slice(0, 100) || null;
    if (kind === 'order') {
      const done = tx(() => {
        if (db.prepare("UPDATE orders SET status = 'paid', bakong_hash = ? WHERE id = ? AND status = 'pending'").run(hash, r.id).changes !== 1) return false;
        db.prepare('UPDATE orders SET paid_at = ?, paid_by = NULL WHERE id = ? AND paid_at IS NULL').run(Date.now(), r.id);
        activity.log(null, 'order.khqr_paid', { id: r.id });
        return true;
      });
      if (!done) return false;
      notices.add(r.user_id, readyOf(r) ? 'order.ready' : 'order.paid', r.id);
      notifier.queue('paid', r.id);
      notifier.scan();
      return true;
    }
    let result;
    try { tx(() => { result = wallet.approve(r.id, null); if (result.ok) db.prepare('UPDATE topup_requests SET bakong_hash = ? WHERE id = ?').run(hash, r.id); }); } catch (err) {
      if (err.code !== 'LIMIT') throw err;
      return problem(kind, r, 'Paid, but adding it would take the balance over the limit. Credit it by hand.'), false;
    }
    if (!result.ok) return false;
    activity.log(null, 'topup.khqr_paid', { email: result.request.email, amount: usd(want) + (result.bonus ? ` (+${usd(result.bonus)} bonus)` : '') });
    notices.add(r.user_id, 'topup.approved', r.id, { cents: want + result.bonus });
    notifier.queue('topuppaid', r.id);
    notifier.scan();
    return true;
  }

  function tokenRefused(error) {
    tokenError = { error, at: Date.now() };
    if (Date.now() - tokenAlertAt < TOKEN_ALERT_EVERY) return;
    tokenAlertAt = Date.now();
    notifier.queue('bakongtoken', 0, { error });
    notifier.scan();
  }

  // Asks Bakong about one row, at most every `minGap` ms. Returns the row as it is now.
  async function check(kind, r, { minGap = 5000 } = {}) {
    if (!bakong.configured || !waiting(kind, r) || !r.khqr_md5 || r.khqr_problem) return r;
    if (r.khqr_checked_at && Date.now() - r.khqr_checked_at < minGap) return r;
    db.prepare(`UPDATE ${KINDS[kind].table} SET khqr_checked_at = ? WHERE id = ?`).run(Date.now(), r.id);
    const res = await bakong.check(r.khqr_md5);
    if (res.auth) tokenRefused(res.error);
    else if (!res.error) tokenError = null;
    if (res.paid) confirm(kind, r, res.tx);
    return one(kind, r.id);
  }

  // Everything waiting whose QR is still payable (or ran out in the last 10 minutes). Run every 20 seconds by server.js.
  async function checkAll() {
    const now = Date.now();
    // top-up QR codes nobody paid: closed, so they do not count against the customer's waiting requests
    db.prepare(`UPDATE topup_requests SET status = 'cancelled', decided_at = ?, note = 'QR code not paid' WHERE status = 'pending' AND method = 'khqr'
      AND khqr_problem IS NULL AND khqr_expires IS NOT NULL AND khqr_expires < ?`).run(now, now - GIVE_UP_AFTER);
    if (!bakong.configured) return 0;
    let paid = 0;
    for (const kind of Object.keys(KINDS)) {
      const rows = db.prepare(`SELECT * FROM ${KINDS[kind].table} WHERE status = 'pending' AND ${KINDS[kind].method} = 'khqr' AND khqr_md5 IS NOT NULL
        AND khqr_problem IS NULL AND khqr_expires > ? ORDER BY id LIMIT 50`).all(now - 10 * 60 * 1000);
      for (const r of rows) if ((await check(kind, r, { minGap: 15000 })).status !== 'pending') paid += 1;
    }
    return paid;
  }

  return { auto: bakong.configured, ensure, check, checkAll, one, status: () => ({ auto: bakong.configured, tokenError }) };
}

module.exports = { createKhqrPay };
