// Discount codes. The admin makes them on the Promotions page; customers type one at checkout.
// A code takes a percentage or a fixed amount off the products (never off delivery). Each customer can use a code once.
// A use counts while its order is not cancelled, so cancelling an order gives the use back.
const { parseUsd } = require('./money');

const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{2,19}$/;
const MAX_PERCENT = 90;
const DAY = 24 * 3600 * 1000;
const KH = 7 * 3600 * 1000; // Cambodia is UTC+7

const normCode = (v) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, '');
// "2026-12-31" -> the last moment of that day in Cambodia.
const endOfDay = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
  if (!m) return null;
  const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - KH;
  return Number.isNaN(start) ? null : start + DAY - 1;
};
const dayOf = (ms) => new Date(ms + KH).toISOString().slice(0, 10);

// How much a coupon takes off a subtotal. Something is always left to pay, so an order never costs 0.
function discountFor(c, subtotal) {
  const raw = c.kind === 'percent' ? Math.round((subtotal * c.value) / 100) : c.value;
  return Math.max(0, Math.min(raw, subtotal - 1));
}

function createCoupons(db) {
  const usesSql = "SELECT COUNT(*) AS n FROM orders WHERE coupon_code = ? COLLATE NOCASE AND status != 'cancelled'";
  const byCode = (code) => db.prepare('SELECT * FROM coupons WHERE code = ? COLLATE NOCASE').get(normCode(code));
  const uses = (code) => db.prepare(usesSql).get(code).n;
  const usedBy = (code, userId) => !!db.prepare(`${usesSql.replace('COUNT(*) AS n', '1')} AND user_id = ?`).get(code, userId);

  // Can this customer use the code on this subtotal right now? Returns { coupon, discount } or { error }.
  // Run it again inside the order's transaction, so the last use of a limited code cannot be taken twice.
  function check(code, userId, subtotal, now = Date.now()) {
    const c = byCode(code);
    if (!c || !c.active) return { error: 'That coupon code is not valid.' };
    if (c.expires_at && c.expires_at < now) return { error: 'That coupon code has expired.' };
    if (usedBy(c.code, userId)) return { error: 'You have already used this coupon code.' };
    if (c.max_uses && uses(c.code) >= c.max_uses) return { error: 'That coupon code has been used up.' };
    if (subtotal < c.min_cents) return { error: 'This coupon needs an order of at least {min}.', min: c.min_cents };
    const discount = discountFor(c, subtotal);
    if (discount < 1) return { error: 'This order is too small for this coupon.' }; // 10% of 4 cents rounds to nothing
    return { coupon: c, discount };
  }

  const list = () => db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM orders o WHERE o.coupon_code = c.code COLLATE NOCASE AND o.status != 'cancelled') AS used,
    (SELECT COALESCE(SUM(o.discount_cents), 0) FROM orders o WHERE o.coupon_code = c.code COLLATE NOCASE AND o.status IN ('paid', 'shipped', 'delivered')) AS given
    FROM coupons c ORDER BY c.active DESC, c.id DESC`).all();
  const one = (id) => db.prepare('SELECT * FROM coupons WHERE id = ?').get(id);

  // Reads the "New coupon" form. Returns { errors, values } or { row } ready to insert.
  function read(body) {
    const values = { code: normCode(body.code), kind: body.kind === 'amount' ? 'amount' : 'percent', value: String(body.value ?? '').trim(),
      min: String(body.min ?? '').trim(), max_uses: String(body.max_uses ?? '').trim(), expires: String(body.expires ?? '').trim() };
    const errors = [];
    if (!CODE_RE.test(values.code)) errors.push('The code must be 3 to 20 letters or numbers (A–Z, 0–9, - and _).');
    else if (byCode(values.code)) errors.push('A coupon with that code already exists.');
    let value = null;
    if (values.kind === 'percent') {
      value = /^\d{1,2}$/.test(values.value) ? Number(values.value) : null;
      if (!value || value > MAX_PERCENT) { errors.push('The discount must be a whole percent from 1 to 90.'); value = null; }
    } else {
      value = parseUsd(values.value);
      if (!value) errors.push('The discount must be an amount like 1.50.');
    }
    const min = values.min === '' ? 0 : parseUsd(values.min);
    if (min === null) errors.push('The minimum order must be an amount like 5.00, or empty.');
    const maxUses = values.max_uses === '' ? null : /^\d{1,6}$/.test(values.max_uses) && Number(values.max_uses) > 0 ? Number(values.max_uses) : NaN;
    if (Number.isNaN(maxUses)) errors.push('The number of uses must be a whole number from 1, or empty for no limit.');
    const expires = values.expires === '' ? null : endOfDay(values.expires);
    if (values.expires !== '' && (!expires || expires < Date.now())) errors.push('The last day must be today or later, or empty.');
    if (errors.length) return { errors, values };
    return { row: { code: values.code, kind: values.kind, value, min_cents: min, max_uses: maxUses, expires_at: expires } };
  }
  function create(r) {
    const { lastInsertRowid } = db.prepare(`INSERT INTO coupons (code, kind, value, min_cents, max_uses, expires_at, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)`).run(r.code, r.kind, r.value, r.min_cents, r.max_uses, r.expires_at, Date.now());
    return Number(lastInsertRowid);
  }
  const setActive = (id, on) => db.prepare('UPDATE coupons SET active = ? WHERE id = ?').run(on ? 1 : 0, id);
  // A code that was never used can be deleted; a used one is only turned off, so old orders still make sense.
  const remove = (id) => db.prepare(`DELETE FROM coupons WHERE id = ? AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.coupon_code = coupons.code COLLATE NOCASE)`).run(id).changes === 1;

  return { check, list, one, read, create, setActive, remove, byCode };
}

// "10% off" / "$2.00 off", in English; translated where it is shown.
const offText = (c, usd) => (c.kind === 'percent' ? { key: '{n}% off', n: c.value } : { key: '{amount} off', amount: usd(c.value) });

module.exports = { createCoupons, discountFor, normCode, offText, dayOf, CODE_RE };
