// Flash sales, bundle deals, invite-a-friend rewards and member (loyalty) levels.
//
// Money rules (all in USD cents):
// - a flash sale changes the product's price itself until the sale ends (order lines keep the price paid);
// - bundle savings and the member discount are taken off the subtotal at checkout and stored on the order;
// - the coupon is checked against what is left after those, so an order can never become free.
const crypto = require('node:crypto');
const { SALES } = require('./dashboard');

const DEFAULT_LEVELS = [
  { name: 'Silver', min: 5000, pct: 2 },
  { name: 'Gold', min: 15000, pct: 4 },
  { name: 'VIP', min: 30000, pct: 6 },
];
const DEFAULT_REFERRAL = 50; // $0.50 for each side
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I
const MAX_BUNDLE_ITEMS = 6;

// The price a product sells for right now. Shared by the views and the cart, so what is shown is what is charged.
function liveSale(p, now = Date.now()) {
  if (!p || !(p.sale_price_cents > 0) || p.sale_price_cents >= p.price_cents || !(p.sale_ends_at > now)) return null;
  return { price: p.sale_price_cents, was: p.price_cents, ends: p.sale_ends_at, pct: Math.round(100 - (p.sale_price_cents * 100) / p.price_cents) };
}
const livePrice = (p, now) => liveSale(p, now)?.price ?? p.price_cents;

function createPromos({ db, wallet, notices, tx, log = console.error }) {
  const read = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
  const put = (k, v) => db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(k, String(v), Date.now());

  // ---------- flash sales ----------
  const sales = () => db.prepare(`SELECT * FROM products WHERE sale_price_cents IS NOT NULL ORDER BY sale_ends_at`).all()
    .map((p) => ({ ...p, live: !!liveSale(p), ended: !(p.sale_ends_at > Date.now()) }));
  const setSale = (productId, cents, endsAt) => db.prepare('UPDATE products SET sale_price_cents = ?, sale_ends_at = ? WHERE id = ?').run(cents, endsAt, productId).changes > 0;
  const endSale = (productId) => db.prepare('UPDATE products SET sale_price_cents = NULL, sale_ends_at = NULL WHERE id = ?').run(productId).changes > 0;

  // ---------- bundles ----------
  const bundleItems = (bundleId) => db.prepare(`SELECT bi.qty, p.* FROM bundle_items bi JOIN products p ON p.id = bi.product_id
    WHERE bi.bundle_id = ? ORDER BY p.name`).all(bundleId);
  const withItems = (b) => {
    const items = bundleItems(b.id);
    const full = items.reduce((s, p) => s + livePrice(p) * p.qty, 0);
    const ready = items.length >= 2 && items.every((p) => p.active && p.stock >= p.qty);
    return { ...b, items, full, saving: Math.max(0, full - b.price_cents), ready };
  };
  const bundles = ({ activeOnly = false } = {}) => db.prepare(`SELECT * FROM bundles ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY id DESC`).all().map(withItems);
  const bundle = (id) => { const b = db.prepare('SELECT * FROM bundles WHERE id = ?').get(id); return b ? withItems(b) : null; };
  // Deals a customer can buy right now (everything in stock, and it really saves money).
  const shopBundles = () => bundles({ activeOnly: true }).filter((b) => b.ready && b.saving > 0);
  const bundlesFor = (productId) => shopBundles().filter((b) => b.items.some((p) => p.id === productId));
  function createBundle({ name, name_km, price, items }) {
    return tx(() => {
      const id = Number(db.prepare('INSERT INTO bundles (name, name_km, price_cents, created_at) VALUES (?, ?, ?, ?)').run(name, name_km || null, price, Date.now()).lastInsertRowid);
      for (const it of items) db.prepare('INSERT INTO bundle_items (bundle_id, product_id, qty) VALUES (?, ?, ?)').run(id, it.product_id, it.qty);
      return id;
    });
  }
  const setBundleActive = (id, on) => db.prepare('UPDATE bundles SET active = ? WHERE id = ?').run(on ? 1 : 0, id).changes > 0;
  const removeBundle = (id) => db.prepare('DELETE FROM bundles WHERE id = ?').run(id).changes > 0;

  // The bundle savings for a cart: complete sets only, best saving first, each cart item used in one deal at most.
  // lines: [{ product, qty }] with product.price_cents already the live price.
  function cartDeals(lines) {
    const left = new Map(lines.map((l) => [l.product.id, l.qty]));
    const price = new Map(lines.map((l) => [l.product.id, l.product.price_cents]));
    const deals = [];
    const candidates = bundles({ activeOnly: true }).map((b) => {
      const per = b.items.reduce((s, p) => s + (price.get(p.id) ?? livePrice(p)) * p.qty, 0);
      return { b, saving: per - b.price_cents };
    }).filter((c) => c.saving > 0 && c.b.items.length >= 2).sort((x, y) => y.saving - x.saving);
    for (const { b, saving } of candidates) {
      const sets = Math.min(...b.items.map((p) => Math.floor((left.get(p.id) || 0) / p.qty)));
      if (!(sets > 0)) continue;
      for (const p of b.items) left.set(p.id, left.get(p.id) - sets * p.qty);
      deals.push({ id: b.id, name: b.name, name_km: b.name_km, sets, cents: sets * saving });
    }
    return { cents: deals.reduce((s, d) => s + d.cents, 0), deals };
  }

  // ---------- member levels (loyalty) ----------
  function loyalty() {
    let levels = DEFAULT_LEVELS;
    try { const saved = JSON.parse(read('promo.loyalty_levels') || 'null'); if (Array.isArray(saved) && saved.length) levels = saved; } catch { /* keep defaults */ }
    return { enabled: read('promo.loyalty') === '1', levels: [...levels].sort((a, b) => a.min - b.min) };
  }
  const spent = (userId) => db.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS n FROM orders WHERE user_id = ? AND status IN ${SALES}`).get(userId).n;
  // { level: {name,min,pct} | null, next: {name,min,pct,need} | null, spent, pct }
  function memberOf(userId) {
    const cfg = loyalty();
    const s = spent(userId);
    if (!cfg.enabled) return { enabled: false, level: null, next: null, spent: s, pct: 0 };
    const level = cfg.levels.filter((l) => s >= l.min).pop() || null;
    const up = cfg.levels.find((l) => s < l.min);
    return { enabled: true, level, next: up ? { ...up, need: up.min - s } : null, spent: s, pct: level ? level.pct : 0 };
  }
  const memberDiscount = (userId, cents) => { const m = memberOf(userId); return { cents: m.pct ? Math.floor((cents * m.pct) / 100) : 0, level: m.level }; };
  // Three levels, each with a name, a spend threshold and a percentage. Returns { errors } or { ok }.
  function saveLoyalty(body) {
    const enabled = body.loyalty === '1';
    const levels = []; const errors = [];
    for (let i = 0; i < 3; i += 1) {
      const name = String(body[`lv_name_${i}`] ?? '').trim();
      const min = String(body[`lv_min_${i}`] ?? '').trim();
      const pct = String(body[`lv_pct_${i}`] ?? '').trim().replace(',', '.');
      if (!name && !min && !pct) continue;
      const minC = /^\d{1,6}(\.\d{1,2})?$/.test(min) ? Math.round(Number(min) * 100) : null;
      const p = /^\d{1,2}(\.\d)?$/.test(pct) ? Number(pct) : null;
      if (!name || name.length > 20) errors.push('Each level needs a name (up to 20 characters).');
      if (minC === null || minC < 100) errors.push('Each level needs a spend of at least 1.00 US dollar.');
      if (p === null || p <= 0 || p > 30) errors.push('Each level discount must be above 0 and up to 30%.');
      levels.push({ name, min: minC, pct: p });
    }
    if (enabled && !levels.length) errors.push('Add at least one level, or turn member levels off.');
    if (new Set(levels.map((l) => l.min)).size !== levels.length) errors.push('Two levels cannot need the same spend.');
    if (errors.length) return { errors: [...new Set(errors)] };
    put('promo.loyalty', enabled ? '1' : '0');
    if (levels.length) put('promo.loyalty_levels', JSON.stringify(levels.sort((a, b) => a.min - b.min)));
    return { ok: true, cfg: loyalty() };
  }

  // ---------- invite a friend ----------
  function referral() {
    const c = Number(read('promo.referral_cents'));
    return { enabled: read('promo.referral') === '1', cents: Number.isInteger(c) && c > 0 ? c : DEFAULT_REFERRAL };
  }
  function saveReferral(body) {
    const enabled = body.referral === '1';
    const raw = String(body.referral_amount ?? '').trim();
    const cents = /^\d{1,2}(\.\d{1,2})?$/.test(raw) ? Math.round(Number(raw) * 100) : null;
    if (cents === null || cents < 10 || cents > 2000) return { errors: ['The invite reward must be from 0.10 to 20.00 US dollars.'] };
    put('promo.referral', enabled ? '1' : '0'); put('promo.referral_cents', cents);
    return { ok: true, cfg: referral() };
  }
  function codeOf(userId) {
    const u = db.prepare('SELECT referral_code FROM users WHERE id = ?').get(userId);
    if (!u) return null;
    if (u.referral_code) return u.referral_code;
    for (let i = 0; i < 20; i += 1) {
      const code = Array.from(crypto.randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
      try {
        if (db.prepare('UPDATE users SET referral_code = ? WHERE id = ? AND referral_code IS NULL').run(code, userId).changes) return code;
        return db.prepare('SELECT referral_code FROM users WHERE id = ?').get(userId).referral_code;
      } catch { /* the code is taken: try another */ }
    }
    return null;
  }
  const byCode = (code) => (/^[A-Z2-9]{6}$/.test(String(code || '').toUpperCase())
    ? db.prepare('SELECT id FROM users WHERE referral_code = ? AND is_admin = 0 AND suspended_at IS NULL').get(String(code).toUpperCase()) : null);
  // Called right after an account is made. Only customers, never yourself.
  function attach(newUserId, referrerId) {
    if (!referrerId || referrerId === newUserId || !referral().enabled) return false;
    return db.prepare('UPDATE users SET referred_by = ? WHERE id = ? AND referred_by IS NULL AND is_admin = 0').run(referrerId, newUserId).changes > 0;
  }
  const invited = (userId) => db.prepare(`SELECT COUNT(*) AS n, COUNT(referral_paid_at) AS paid FROM users WHERE referred_by = ?`).get(userId);
  // Gives the reward once a friend's first order is paid: the same amount to the friend and to who invited them.
  function scanReferrals() {
    const cfg = referral();
    if (!cfg.enabled) return 0;
    let n = 0;
    try {
      const rows = db.prepare(`SELECT u.id, u.referred_by FROM users u WHERE u.referred_by IS NOT NULL AND u.referral_paid_at IS NULL
        AND EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id AND o.status IN ${SALES}) LIMIT 100`).all();
      for (const r of rows) {
        let done = false;
        tx(() => {
          if (db.prepare('UPDATE users SET referral_paid_at = ? WHERE id = ? AND referral_paid_at IS NULL').run(Date.now(), r.id).changes !== 1) return;
          done = true;
          wallet.move(r.id, cfg.cents, 'referral', { ref: 'invited' });
          const inviter = db.prepare('SELECT id FROM users WHERE id = ? AND is_admin = 0 AND suspended_at IS NULL').get(r.referred_by);
          if (inviter) wallet.move(inviter.id, cfg.cents, 'referral', { ref: 'invite' });
        });
        if (!done) continue;
        n += 1;
        notices.add(r.id, 'referral.welcome', r.id, { cents: cfg.cents });
        notices.add(r.referred_by, 'referral.reward', r.id, { cents: cfg.cents });
      }
    } catch (err) {
      log(`Invite rewards failed: ${err.message}`);
    }
    return n;
  }

  return {
    sales, setSale, endSale,
    bundles, bundle, shopBundles, bundlesFor, createBundle, setBundleActive, removeBundle, cartDeals, MAX_BUNDLE_ITEMS,
    loyalty, memberOf, memberDiscount, saveLoyalty,
    referral, saveReferral, codeOf, byCode, attach, invited, scanReferrals,
  };
}

module.exports = { createPromos, liveSale, livePrice, DEFAULT_LEVELS };
