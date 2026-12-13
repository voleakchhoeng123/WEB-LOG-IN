// Payment settings. What is typed on the admin Payments page is saved in the database and wins over .env;
// anything never changed there keeps working from .env, so an older setup behaves exactly as before.
const { PAYMENT_ORDER } = require('./shopData');
const numbering = require('./numbering');
const { ACCOUNT_RE } = require('./khqr');
const { isPublicUrl } = require('./telegram');

const ONLINE = PAYMENT_ORDER.filter((m) => m !== 'cod');
const MAX_FEE = 20;           // a payment fee above 20% is surely a typo
const MAX_ACCOUNT = 200;

// Parses "0.5" or "1,5" into a percentage with at most 2 decimals, or null if it is not a sensible number.
function parseFee(v) {
  const s = String(v ?? '').trim().replace(',', '.');
  if (s === '') return 0;
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n >= 0 && n <= MAX_FEE ? n : null;
}

function createSettings(db, envPayments = {}) {
  const get = db.prepare('SELECT value FROM settings WHERE key = ?');
  const put = db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  const read = (key) => get.get(key)?.value;

  // Effective settings of every method right now: { cod: { enabled, account, fee }, aba: {...}, ... }
  function payments() {
    const out = {};
    for (const m of PAYMENT_ORDER) {
      const savedAccount = read(`pay.${m}.account`);
      const account = m === 'cod' ? '' : (savedAccount !== undefined ? savedAccount : String(envPayments[m] || '')).trim();
      const flag = read(`pay.${m}.enabled`);
      // Cash on delivery is on unless turned off. An online method is on when it has account details, unless turned off.
      const enabled = flag === '0' ? false : (m === 'cod' || account !== '');
      const fee = parseFee(read(`pay.${m}.fee`)) ?? 0;
      out[m] = { enabled, account, fee };
    }
    return out;
  }

  // Saves the form. Returns { errors: [{ key, method? }], values } (key is an English message) or { changed: [method, ...] }.
  function savePayments(body) {
    const before = payments();
    const next = {}; const errors = [];
    for (const m of PAYMENT_ORDER) {
      const enabled = body[`${m}_enabled`] === '1';
      const account = m === 'cod' ? '' : String(body[`${m}_account`] ?? '').trim();
      const fee = parseFee(body[`${m}_fee`]);
      if (account.length > MAX_ACCOUNT) errors.push({ key: 'Account details must be 200 characters or fewer.' });
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u0008\u000b-\u001f]/.test(account)) errors.push({ key: 'Account details contain characters that are not allowed.' });
      if (fee === null) errors.push({ key: 'The payment fee must be a percentage from 0 to 20, like 0.5.' });
      if (enabled && m !== 'cod' && !account) errors.push({ key: 'Add the account details for {method} before turning it on.', method: m });
      next[m] = { enabled, account, fee: fee ?? 0, feeText: String(body[`${m}_fee`] ?? '') };
    }
    if (!PAYMENT_ORDER.some((m) => next[m].enabled && (m === 'cod' || next[m].account))) errors.push({ key: 'Keep at least one payment method turned on.' });
    if (errors.length) return { errors: [...new Map(errors.map((e) => [e.key + (e.method || ''), e])).values()], values: next };
    const now = Date.now();
    const changed = [];
    for (const m of PAYMENT_ORDER) {
      put.run(`pay.${m}.enabled`, next[m].enabled ? '1' : '0', now);
      put.run(`pay.${m}.fee`, String(next[m].fee), now);
      if (m !== 'cod') put.run(`pay.${m}.account`, next[m].account, now);
      const b = before[m];
      if (b.enabled !== next[m].enabled || b.fee !== next[m].fee || (m !== 'cod' && b.account !== next[m].account)) changed.push(m);
    }
    return { changed };
  }

  // ---- numbering: how order numbers and top-up references look ----
  function loadNumbering() {
    const orderDigits = Number(read('num.order_digits'));
    numbering.apply({
      ...(read('num.order_prefix') !== undefined && { orderPrefix: read('num.order_prefix') }),
      ...(Number.isInteger(orderDigits) && orderDigits >= 1 && orderDigits <= 8 && { orderDigits }),
      ...(read('num.topup_prefix') && { topupPrefix: read('num.topup_prefix') }),
    });
    return numbering.get();
  }
  function saveNumbering(body) {
    const r = numbering.parse(body);
    if (r.errors.length) return { errors: r.errors, values: r.raw };
    const before = numbering.get();
    const now = Date.now();
    put.run('num.order_prefix', r.values.orderPrefix, now);
    put.run('num.order_digits', String(r.values.orderDigits), now);
    put.run('num.topup_prefix', r.values.topupPrefix, now);
    loadNumbering();
    return { changed: JSON.stringify(before) !== JSON.stringify(numbering.get()) };
  }
  // ---- promotion: a permanent bonus on every top-up (on by default, 5%) ----
  const BONUS_DEFAULT_PCT = 5;
  function topupBonus() {
    const flag = read('promo.topup_bonus');
    const saved = parseFloat(read('promo.topup_bonus_pct'));
    const pct = Number.isFinite(saved) && saved > 0 && saved <= 50 ? saved : BONUS_DEFAULT_PCT;
    const enabled = flag !== '0';
    return { enabled, pct, bp: enabled ? Math.round(pct * 100) : 0 };
  }
  function saveTopupBonus(body) {
    const enabled = body.enabled === '1';
    const raw = String(body.pct ?? '').trim().replace(',', '.');
    const ok = /^\d{1,2}(\.\d{1,2})?$/.test(raw) && Number(raw) > 0 && Number(raw) <= 50;
    if (!ok && (enabled || raw !== '')) return { errors: ['The bonus must be a percentage above 0 and up to 50, like 5.'], values: { enabled, pct: raw } };
    const before = topupBonus();
    const now = Date.now();
    put.run('promo.topup_bonus', enabled ? '1' : '0', now);
    if (ok) put.run('promo.topup_bonus_pct', String(Number(raw)), now);
    const after = topupBonus();
    return { changed: before.enabled !== after.enabled || before.pct !== after.pct, bonus: after };
  }

  // ---- Bakong KHQR: the account the QR codes pay into ----
  function khqr() {
    const accountId = read('khqr.account') || '';
    const name = read('khqr.name') || 'SELLING KH';
    const city = read('khqr.city') || 'Phnom Penh';
    const currency = read('khqr.currency') === 'KHR' ? 'KHR' : 'USD';  // what the QR asks for: dollars, or riel at the shop's rate
    const accountInfo = read('khqr.account_info') || '';  // account number, for banks that share one Bakong ID (ACLEDA)
    const bank = read('khqr.bank') || '';
    return { enabled: read('khqr.enabled') === '1' && !!accountId, accountId, accountInfo, bank, name, city, currency };
  }
  function saveKhqr(body) {
    const v = { enabled: body.enabled === '1', accountId: String(body.account ?? '').trim(), name: String(body.name ?? '').trim(), city: String(body.city ?? '').trim(),
      currency: body.currency === 'KHR' ? 'KHR' : 'USD', accountInfo: String(body.account_info ?? '').trim(), bank: String(body.bank ?? '').trim() };
    const errors = [];
    if ((v.enabled || v.accountId) && !ACCOUNT_RE.test(v.accountId)) errors.push('Enter your Bakong account ID, like yourname@aclb.');
    if (v.accountInfo && !/^[A-Za-z0-9._-]{3,32}$/.test(v.accountInfo)) errors.push('The account number can only have digits and English letters (3 to 32).');
    if (v.bank && !/^[\x20-\x7e]{2,32}$/.test(v.bank)) errors.push('The bank name must be 2 to 32 English letters, like ACLEDA.');
    if (!/^[\x20-\x7e]{2,25}$/.test(v.name)) errors.push('The name on the QR must be 2 to 25 English letters, digits or spaces.');
    if (!/^[\x20-\x7e]{2,15}$/.test(v.city)) errors.push('The city must be 2 to 15 English letters, like Phnom Penh.');
    if (errors.length) return { errors, values: v };
    const before = khqr(); const now = Date.now();
    put.run('khqr.enabled', v.enabled ? '1' : '0', now);
    put.run('khqr.account', v.accountId, now);
    put.run('khqr.name', v.name, now);
    put.run('khqr.city', v.city, now);
    put.run('khqr.currency', v.currency, now);
    put.run('khqr.account_info', v.accountInfo, now);
    put.run('khqr.bank', v.bank, now);
    const changed = JSON.stringify(before) !== JSON.stringify(khqr());
    if (changed) db.prepare("DELETE FROM settings WHERE key = 'khqr.test'").run(); // an old test QR would still carry the old account or name
    return { changed, khqr: khqr() };
  }

  // ---- unpaid orders: cancel them after a while so their stock goes back on sale ----
  // `since` is when the rule was last switched on: orders placed before that are never cancelled by it.
  if (read('orders.expire_since') === undefined) put.run('orders.expire_since', String(Date.now()), Date.now());
  function orderExpiry() {
    const n = parseInt(read('orders.expire_hours'), 10);
    return { enabled: read('orders.expire_enabled') !== '0', hours: Number.isInteger(n) && n >= 1 && n <= 168 ? n : 24, since: Number(read('orders.expire_since')) || 0 };
  }
  function saveOrderExpiry(body) {
    const enabled = body.enabled === '1';
    const raw = String(body.hours ?? '').trim();
    if (!/^\d{1,3}$/.test(raw) || Number(raw) < 1 || Number(raw) > 168) return { errors: ['The time limit must be a whole number of hours from 1 to 168.'], values: { enabled, hours: raw } };
    const before = orderExpiry();
    const now = Date.now();
    put.run('orders.expire_enabled', enabled ? '1' : '0', now);
    put.run('orders.expire_hours', String(Number(raw)), now);
    if (enabled && !before.enabled) put.run('orders.expire_since', String(now), now);
    return { changed: before.enabled !== enabled || before.hours !== Number(raw), expiry: orderExpiry() };
  }

  // ---- Telegram alerts: stock (on or off, and what counts as "low"), new orders, top-up requests ----
  function notifications() {
    const n = parseInt(read('notify.threshold'), 10);
    return { enabled: read('notify.enabled') !== '0', threshold: Number.isInteger(n) && n >= 1 && n <= 100 ? n : 5,
      orders: read('notify.orders') !== '0', topups: read('notify.topups') !== '0', restock: read('notify.restock') !== '0', price: read('notify.price') !== '0', shopUrl: read('notify.shop_url') || '',
      health: read('notify.health') !== '0', daily: read('notify.daily') !== '0', dailyHour: dailyHour(read('notify.daily_hour')) ?? 21, dailyLast: read('notify.daily_last') || '' };
  }
  // The hour (Cambodia time, 0-23) the daily summary goes out, or null if it is not a valid hour.
  function dailyHour(v) { const s = String(v ?? '').trim(); return /^\d{1,2}$/.test(s) && Number(s) <= 23 ? Number(s) : null; }
  const markDailySent = (day) => put.run('notify.daily_last', day, Date.now());
  function saveNotifications(body) {
    const raw = String(body.threshold ?? '').trim();
    if (!/^\d{1,3}$/.test(raw) || Number(raw) < 1 || Number(raw) > 100) return { errors: ['The low-stock level must be a whole number from 1 to 100.'], values: { enabled: body.enabled === '1', threshold: raw, orders: body.orders === '1', topups: body.topups === '1', restock: body.restock === '1', price: body.price === '1', shopUrl: String(body.shop_url ?? '').trim(), health: body.health === '1', daily: body.daily === '1', dailyHour: String(body.daily_hour ?? '') } };
    const shopUrl = String(body.shop_url ?? '').trim().replace(/\/+$/, '');
    if (shopUrl && (!isPublicUrl(shopUrl) || shopUrl.length > 200)) return { errors: ['The shop link must be your public web address, like https://sellingkh.com (not localhost).'], values: { enabled: body.enabled === '1', threshold: raw, orders: body.orders === '1', topups: body.topups === '1', restock: body.restock === '1', price: body.price === '1', shopUrl, health: body.health === '1', daily: body.daily === '1', dailyHour: String(body.daily_hour ?? '') } };
    const hour = body.daily_hour === undefined ? notifications().dailyHour : dailyHour(body.daily_hour);
    if (hour === null) return { errors: ['Please choose the hour for the daily summary.'], values: { enabled: body.enabled === '1', threshold: raw, orders: body.orders === '1', topups: body.topups === '1', restock: body.restock === '1', price: body.price === '1', shopUrl, health: body.health === '1', daily: body.daily === '1', dailyHour: String(body.daily_hour ?? '') } };
    const now = Date.now();
    put.run('notify.shop_url', shopUrl, now);
    put.run('notify.daily', body.daily === '1' ? '1' : '0', now);
    put.run('notify.health', body.health === '1' ? '1' : '0', now);
    put.run('notify.daily_hour', String(hour), now);
    put.run('notify.enabled', body.enabled === '1' ? '1' : '0', now);
    put.run('notify.threshold', raw, now);
    put.run('notify.orders', body.orders === '1' ? '1' : '0', now);
    put.run('notify.topups', body.topups === '1' ? '1' : '0', now);
    put.run('notify.restock', body.restock === '1' ? '1' : '0', now);
    put.run('notify.price', body.price === '1' ? '1' : '0', now);
    return { ok: true };
  }

  loadNumbering(); // the saved look applies from the moment the shop starts

  return { payments, savePayments, ONLINE, loadNumbering, saveNumbering, topupBonus, saveTopupBonus, notifications, saveNotifications, markDailySent, orderExpiry, saveOrderExpiry, khqr, saveKhqr, numbering: () => numbering.get() };
}

module.exports = { createSettings, parseFee };
