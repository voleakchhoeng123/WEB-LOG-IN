// Telegram alerts for the shop owner. The bot token and chat id come from .env (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID) and are
// never stored in the database or shown on a page. Messages contain order numbers, product names, amounts and stock counts
// only: no customer data (no name, phone, address or payment reference).
//
// New orders and top-up requests are put in a queue (the telegram_queue table) and removed once Telegram has accepted
// them, so a short outage or a restart does not lose them. Anything still unsent after a day is dropped.
//
// Stock alerts: when a product falls to the low level (5 left by default) one message is sent; when it runs out, one more.
// It is not repeated while the stock stays at that level, and it starts over once the product is restocked above the level.

const { usd } = require('./money');
const { orderNo } = require('./numbering');
const { PAYMENT_LABEL } = require('./shopData');

const BRAND = 'SELLING KH';
const QUEUE_TTL = 24 * 60 * 60 * 1000;
const MAX_MESSAGE = 3800;            // Telegram refuses messages over 4096 characters
const MAX_LINES = 8;                 // products listed per order
const DEFAULT_THRESHOLD = 5;
const RETRY_FIRST = 30 * 1000;       // after a failed send, try again in 30 s, then 1, 2, 4 minutes ...
const RETRY_MAX = 5 * 60 * 1000;     // ... never waiting more than 5 minutes
const SEND_TIMEOUT = 20000;          // a slow connection to Telegram gets 20 s before a send counts as failed

// Telegram buttons need an address on the internet: not localhost, not a bare IP address.
const isPublicUrl = (u) => {
  try {
    const url = new URL(String(u || ''));
    return ['http:', 'https:'].includes(url.protocol) && /\.[a-z]{2,}$/i.test(url.hostname) && !/(^|\.)localhost$/i.test(url.hostname);
  } catch { return false; }
};
const html = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const nameOf = (p) => (p.name_km && p.name_km.trim() !== p.name.trim() ? `${p.name} (${p.name_km})` : p.name);

function createNotifier({ db, settings, telegram = {}, baseUrl = '', log = () => {} }) {
  const token = String(telegram.token || '').trim();
  const chatId = String(telegram.chatId || '').trim();
  const apiBase = String(telegram.apiBase || 'https://api.telegram.org').replace(/\/$/, '');
  const configured = !!(token && chatId);

  let last = null;        // { kind, ok, error, at } for the Notifications page
  let retryAt = 0;
  let failures = 0;
  const backoff = () => { failures += 1; retryAt = Date.now() + Math.min(RETRY_MAX, RETRY_FIRST * 2 ** (failures - 1)); };
  let running = false; let again = false;
  let timer = null;

  const clean = (msg) => String(msg || '').split(token).join('***'); // the token must never end up in a log or on a page
  // Cambodia time, like 2026-11-07 01:25 PM.
  const stamp = (ms = Date.now()) => {
    const d = new Date(ms + 7 * 3600 * 1000);
    const h = d.getUTCHours(); const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(h % 12 || 12)}:${pad(d.getUTCMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
  };
  // The 🛒 BUY NOW button under a product message. Telegram only accepts real web addresses, so it appears once
  // the shop is online with https (BASE_URL); on a computer (localhost) the message goes without it.
  // The address customers open: the one saved on the Notifications page, else BASE_URL when it is a public address.
  const shopUrl = () => (settings.notifications().shopUrl || (isPublicUrl(baseUrl) ? baseUrl : '')).replace(/\/$/, '');
  const buyButton = (productId) => (shopUrl() ? { inline_keyboard: [[{ text: '🛒 BUY NOW', url: `${shopUrl()}/shop/${productId}` }]] } : null);
  // One product message in the shop's format: a title, the lines, then the time.
  // Without a public address there is no button; the message then carries a BUY NOW link in its text instead
  // (Telegram accepts that even for localhost; it opens on the computer the shop runs on).
  const card = (icon, title, lines, productId = null) => `${icon} <b>${title}</b>\n\n${lines.map(([k, v]) => `${k}: ${html(v)}`).join('\n')}\n\n⏰ ${stamp()}`
    + (productId && !shopUrl() && /^https?:\/\//.test(baseUrl) ? `\n\n<a href="${html(baseUrl.replace(/\/$/, ''))}/shop/${productId}">🛒 BUY NOW</a>` : '');
  const money = (cents) => `${(cents / 100).toFixed(2)} USD`;
  // Approve / Reject under a top-up message. A tap asks "are you sure?" first (see tgActions.js).
  const topupButtons = (id) => ({ inline_keyboard: [[{ text: '✅ Approve', callback_data: `tu:ask:${id}` }, { text: '❌ Reject', callback_data: `tu:rej:${id}` }]] });

  const link = (path, label) => (/^https:\/\//.test(baseUrl) ? `\n<a href="${html(baseUrl.replace(/\/$/, ''))}${path}">${html(label)}</a>` : '');

  // Sends one message. Never throws: returns { ok, error }.
  async function send(text, kind = 'stock', markup = null) {
    if (!configured) return { ok: false, error: 'Telegram is not set up.' };
    let result;
    try {
      const res = await fetch(`${apiBase}/bot${token}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(markup && { reply_markup: markup }) }),
        signal: AbortSignal.timeout(SEND_TIMEOUT),
      });
      const body = await res.json().catch(() => ({}));
      result = res.ok && body.ok ? { ok: true } : { ok: false, error: clean(body.description || `Telegram answered ${res.status}`) };
    } catch (err) {
      result = { ok: false, error: clean(err.name === 'TimeoutError' ? 'Telegram did not answer in time.' : `Could not reach Telegram (${err.cause?.code || err.message})`) };
    }
    last = { kind, ok: result.ok, error: result.error || '', at: Date.now() };
    if (result.ok) { retryAt = 0; failures = 0; } // a working Telegram clears any waiting period after an earlier failure
    if (!result.ok) log(`Telegram message failed: ${result.error}`);
    return result;
  }

  // Any other Bot API call (used by the Approve / Reject buttons). Never throws: returns { ok, result, error, status }.
  async function api(method, body = {}, timeoutMs = 8000) {
    if (!configured) return { ok: false, error: 'Telegram is not set up.' };
    try {
      const res = await fetch(`${apiBase}/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      const data = await res.json().catch(() => ({}));
      return res.ok && data.ok ? { ok: true, result: data.result } : { ok: false, status: res.status, error: clean(data.description || `Telegram answered ${res.status}`) };
    } catch (err) {
      return { ok: false, error: clean(err.name === 'TimeoutError' ? 'Telegram did not answer in time.' : `Could not reach Telegram (${err.cause?.code || err.message})`) };
    }
  }

  const levelOf = (p, threshold) => (!p.active ? null : p.stock <= 0 ? 'out' : p.stock <= threshold ? 'low' : null);
  const lineOf = (p) => (p.stock <= 0 ? `• <b>${html(nameOf(p))}</b>: OUT OF STOCK` : `• <b>${html(nameOf(p))}</b>: only ${p.stock} left`);

  // ---------- new orders and top-up requests ----------
  const wanted = (kind, cfg) => (kind.startsWith('bakong') ? true : kind.startsWith('topup') ? cfg.topups : kind === 'restock' ? cfg.restock : kind === 'price' ? cfg.price : cfg.orders);
  function queue(kind, refId, detail = {}) {
    if (!configured || !wanted(kind, settings.notifications())) return;
    db.prepare('INSERT INTO telegram_queue (kind, ref_id, detail, created_at) VALUES (?, ?, ?, ?)').run(kind, Number(refId), JSON.stringify(detail), Date.now());
  }
  const payName = (m) => PAYMENT_LABEL[m] || m;

  // The text for one queued entry, or null if there is nothing left to say (turned off, or already dealt with).
  function messageFor(row, cfg) {
    if (!wanted(row.kind, cfg)) return null;
    if (row.kind === 'restock' || row.kind === 'price') { // product messages: each one on its own, with a BUY NOW button
      const p = db.prepare('SELECT id, name, name_km, stock, active FROM products WHERE id = ?').get(row.ref_id);
      let d = {}; try { d = JSON.parse(row.detail || '{}'); } catch { /* keep empty */ }
      if (!p) return null;
      const markup = p.active ? buyButton(p.id) : null;
      if (row.kind === 'price') {
        const diff = d.new - d.old;
        return { single: true, markup, text: card('💰', 'PRICE UPDATED', [['Product', nameOf(p)], ['Old Price', money(d.old)], ['New Price', money(d.new)],
          diff < 0 ? ['You Save', money(-diff)] : ['Change', `+${money(diff)}`]], p.active ? p.id : null) };
      }
      return { single: true, markup, text: card('📦', 'STOCK UPDATED', [['Product', nameOf(p)], ['Added', `+${Number(d.n) || 0}`],
        ['Previous Stock', String(d.old ?? '')], ['New Stock', String(d.new ?? '')], ['Available', String(p.stock)]], p.active ? p.id : null) };
    }
    if (row.kind === 'bakongexpiry') {
      let d = {}; try { d = JSON.parse(row.detail || '{}'); } catch { /* keep empty */ }
      const when = d.days > 1 ? `in ${d.days} days` : d.days === 1 ? 'tomorrow' : 'today (or it already has)';
      return `⏳ <b>Your Bakong token stops working ${when}.</b>\nAfter that, KHQR payments are no longer confirmed automatically. Log in at api-bakong.nbc.gov.kh, renew the token, put it in .env as BAKONG_TOKEN and restart the shop.${link('/admin/payments#khqr', 'Open Payments')}`;
    }
    if (row.kind === 'bakongtoken') {
      let d = {}; try { d = JSON.parse(row.detail || '{}'); } catch { /* keep empty */ }
      return `⚠️ <b>Bakong refused the KHQR token</b> (${html(d.error || 'unknown reason')}).\nKHQR payments are NOT being confirmed automatically. Get a new token at api-bakong.nbc.gov.kh, put it in .env as BAKONG_TOKEN and restart the shop.${link('/admin/payments#khqr', 'Open Payments')}`;
    }
    const why = () => { try { return JSON.parse(row.detail || '{}').why || ''; } catch { return ''; } };
    const hasProof = (column) => !!db.prepare(`SELECT 1 FROM payment_proofs WHERE ${column} = ?`).get(row.ref_id);
    if (row.kind === 'topupproof') {
      const r = db.prepare('SELECT * FROM topup_requests WHERE id = ?').get(row.ref_id);
      if (!r || r.status !== 'pending') return null;
      return { single: true, kind: 'topup', markup: topupButtons(r.id),
        text: `📎 <b>Screenshot for top-up request #${r.id}</b> (${usd(r.amount_cents)}). Check it, then approve.${link('/admin/payments', 'Open Payments')}` };
    }
    if (row.kind === 'topupproblem') {
      const r = db.prepare('SELECT * FROM topup_requests WHERE id = ?').get(row.ref_id);
      if (!r) return null;
      return `⚠️ <b>Check the KHQR payment for top-up #${r.id}</b> (${usd(r.amount_cents)}): ${html(why())} It was not credited.${link('/admin/payments#topups', 'Open Payments')}`;
    }
    // A finished top-up, however it was confirmed: Bakong (topuppaid), the Payments page or a Telegram button (topupdone).
    if (row.kind === 'topuppaid' || row.kind === 'topupdone') {
      const r = db.prepare(`SELECT r.*, u.name, u.email, u.balance_cents FROM topup_requests r JOIN users u ON u.id = r.user_id WHERE r.id = ?`).get(row.ref_id);
      if (!r || r.status !== 'approved') return null;
      let d = {}; try { d = JSON.parse(row.detail || '{}'); } catch { /* keep empty */ }
      const how = row.kind === 'topuppaid' ? 'Paid by KHQR, confirmed by Bakong' : d.via === 'telegram' ? `Approved on Telegram${d.by ? ` by ${html(d.by)}` : ''}` : `Approved on the website${d.by ? ` by ${html(d.by)}` : ''}`;
      return `✅ <b>Top-up #${r.id} successful</b>: ${usd(r.amount_cents)}${r.bonus_cents ? ` + ${usd(r.bonus_cents)} bonus` : ''}\n`
        + `👤 ${html(r.name)} · ${html(r.email)}\n💳 ${html(payName(r.method))} · ${how}\n💼 Balance now ${usd(r.balance_cents)}\n⏰ ${stamp()}`
        + link(`/admin/customers/${r.user_id}`, 'Open customer');
    }
    if (row.kind === 'topup') {
      const r = db.prepare(`SELECT r.*, u.name, u.email, u.phone, u.contact, u.balance_cents,
        (SELECT COUNT(*) FROM topup_requests x WHERE x.user_id = r.user_id AND x.status = 'approved') AS approved_before
        FROM topup_requests r JOIN users u ON u.id = r.user_id WHERE r.id = ?`).get(row.ref_id);
      if (!r || r.status !== 'pending') return null;
      const bonus = Math.round((r.amount_cents * (r.bonus_bp || 0)) / 10000);
      const reach = [r.phone, r.contact].map((x) => String(x || '').trim()).filter(Boolean);
      const lines = [
        `👤 ${html(r.name)} · ${html(r.email)}`,
        ...(reach.length ? [`📞 ${html(reach.join(' · '))}`] : []),
        r.method === 'khqr' ? `💳 ${html(payName(r.method))} · ${r.khqr_riel ? `${r.khqr_riel.toLocaleString('en-US')}៛` : usd(r.amount_cents)} · waiting for the customer to scan`
          : `💳 ${html(payName(r.method))} · Ref <code>${html(r.reference)}</code>`,
        ...(bonus > 0 ? [`🎁 Bonus +${usd(bonus)} (${(r.bonus_bp / 100).toFixed(r.bonus_bp % 100 ? 1 : 0)}%) when approved`] : []),
        `💼 Balance ${usd(r.balance_cents)} → ${usd(r.balance_cents + r.amount_cents + bonus)} after approval`,
        r.approved_before ? `🗂 ${r.approved_before} earlier top-up${r.approved_before === 1 ? '' : 's'} approved` : '🆕 First top-up from this customer',
        ...(r.method === 'khqr' ? [] : [hasProof('topup_id') ? '📎 Screenshot attached' : '⏳ No screenshot yet']),
        `⏰ ${stamp(r.created_at)}`,
      ];
      const next = r.method === 'khqr'
        ? 'It is added by itself once Bakong confirms the payment (you get another message). If the customer paid and nothing happens, check your bank, then tap Approve.'
        : 'Check the money arrived, then tap Approve.';
      return { single: true, kind: 'topup', markup: topupButtons(r.id),
        text: `💰 <b>Top-up request #${r.id}</b>: ${usd(r.amount_cents)}\n${lines.join('\n')}\n\n${next}`
        + link('/admin/payments#topups', 'Open Payments') + link(`/admin/customers/${r.user_id}`, 'Open customer') };
    }
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(row.ref_id);
    if (!o) return null;
    const open = link(`/orders/${o.id}`, 'Open the order');
    if (row.kind === 'paid') return saleText(o, '✅ <b>SALE</b>', 'Paid by KHQR, confirmed by Bakong', open);
    if (row.kind === 'khqrproblem') {
      return `⚠️ <b>Check the KHQR payment for order ${html(orderNo(o.id))}</b> (${usd(o.total_cents)}): ${html(why())} It was not marked paid.${open}`;
    }
    if (row.kind === 'expired') {
      return `⌛ <b>Order ${html(orderNo(o.id))}</b> (${usd(o.total_cents)}) was cancelled: not paid in time. Its stock is back on sale.\nIf the customer did pay, please contact them.${open}`;
    }
    if (o.status === 'cancelled') return null;
    if (row.kind === 'proof') {
      return o.status === 'pending' ? `📎 <b>Payment screenshot for order ${html(orderNo(o.id))}</b> (${usd(o.total_cents)}). Check your account, then mark it paid.${open}` : null;
    }
    const paid = o.status !== 'pending';
    const state = paid ? (o.payment_method === 'wallet' ? 'paid straight away' : 'PAID')
      : o.payment_method === 'cod' ? 'collect on delivery' : o.payment_method === 'khqr' ? 'waiting for the customer to scan the KHQR' : 'waiting for payment';
    return saleText(o, paid ? '✅ <b>SALE</b>' : '🛒 <b>New order</b>', state, open);
  }

  // One purchase: who bought, what, how it was paid and what still has to be done.
  function saleText(o, title, state, open) {
    const u = db.prepare('SELECT name, email, balance_cents FROM users WHERE id = ?').get(o.user_id) || {};
    const items = db.prepare(`SELECT i.*, p.delivery_mode FROM order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ? ORDER BY i.id`).all(o.id);
    const lines = items.slice(0, MAX_LINES).map((i) => `• ${html(nameOf(i))} × ${i.qty} · ${usd(i.unit_price_cents * i.qty)}`);
    if (items.length > MAX_LINES) lines.push(`• and ${items.length - MAX_LINES} more`);
    const reach = [o.ship_phone, o.contact].map((x) => String(x || '').trim()).filter(Boolean);
    const paid = o.status !== 'pending';
    const manual = items.filter((i) => i.delivery_mode !== 'items');
    const delivery = !paid ? null : !o.is_digital ? `🚚 Ship it to ${html(o.ship_province)}`
      : !manual.length ? '📦 Codes / links were sent to the customer automatically'
        : o.delivery_info ? '📦 Delivered' : `📦 You need to send: ${html(manual.map((i) => nameOf(i)).join(', '))}`;
    return [
      `${title} · order ${html(orderNo(o.id))}: ${usd(o.total_cents)}`,
      `👤 ${html(o.ship_name || u.name || '')}${u.email ? ` · ${html(u.email)}` : ''}`,
      ...(reach.length ? [`📞 ${html(reach.join(' · '))}`] : []),
      ...lines,
      ...(o.bundle_cents ? [`🎁 Bundle deal: −${usd(o.bundle_cents)}`] : []),
      ...(o.loyalty_cents ? [`⭐ ${html(o.loyalty_level || 'Member')} member: −${usd(o.loyalty_cents)}`] : []),
      ...(o.discount_cents ? [`🏷 Coupon ${html(o.coupon_code || '')}: −${usd(o.discount_cents)}`] : []),
      `💳 ${html(payName(o.payment_method))} · ${state}`,
      ...(paid && o.payment_method === 'wallet' ? [`💼 Balance left ${usd(u.balance_cents || 0)}`] : []),
      ...(o.account_info ? [`🎮 Player ID <code>${html(o.account_info)}</code>`] : []),
      ...(delivery ? [delivery] : []),
      `⏰ ${stamp(o.created_at)}`,
    ].join('\n') + open;
  }

  async function drain() {
    db.prepare('DELETE FROM telegram_queue WHERE created_at < ?').run(Date.now() - QUEUE_TTL);
    const drop = db.prepare('DELETE FROM telegram_queue WHERE id = ?');
    while (Date.now() >= retryAt) {
      const rows = db.prepare('SELECT * FROM telegram_queue ORDER BY id LIMIT 20').all();
      if (!rows.length) return;
      const cfg = settings.notifications();
      const parts = []; const ids = []; let size = 0;
      const first = messageFor(rows[0], cfg);
      if (first && first.single) { // a product message goes alone, with its button
        if (!(await send(first.text, first.kind || 'product', first.markup)).ok) { backoff(); return; }
        drop.run(rows[0].id);
        continue;
      }
      for (const row of rows) { // several waiting entries go out together, as long as they fit in one message
        const part = row === rows[0] ? first : messageFor(row, cfg);
        if (part && part.single) break; // sent on its own next time round
        if (part && parts.length && size + part.length > MAX_MESSAGE) break;
        ids.push(row.id);
        if (part) { parts.push(part); size += part.length + 2; }
      }
      if (parts.length && !(await send(parts.join('\n\n'), 'order')).ok) { backoff(); return; }
      for (const id of ids) drop.run(id);
    }
  }

  // Sends what is queued, then looks at every product and sends one message for everything that just became low or out.
  let current = Promise.resolve();
  const scan = () => {
    if (running) { again = true; return current; }
    current = scanNow();
    return current;
  };
  async function scanNow() {
    const cfg = settings.notifications();
    if (!configured) return;
    running = true;
    try {
      await drain();
      if (!cfg.enabled) return; // stock alerts off (orders and top-ups have their own switches)
      const rows = db.prepare(`SELECT p.id, p.name, p.name_km, p.stock, p.active, a.level AS prev FROM products p
        LEFT JOIN stock_alerts a ON a.product_id = p.id WHERE (p.active = 1 AND p.stock <= ?) OR a.product_id IS NOT NULL`).all(cfg.threshold);
      const fresh = [];
      for (const p of rows) {
        const level = levelOf(p, cfg.threshold);
        if (!level) db.prepare('DELETE FROM stock_alerts WHERE product_id = ?').run(p.id);            // restocked or hidden: start over
        else if (!p.prev || (p.prev === 'low' && level === 'out')) fresh.push({ ...p, level });       // newly low, or low -> out
        else if (p.prev === 'out' && level === 'low') db.prepare("UPDATE stock_alerts SET level = 'low' WHERE product_id = ?").run(p.id); // partly restocked: no message
      }
      fresh.sort((a, b) => (a.level === 'out' ? 0 : 1) - (b.level === 'out' ? 0 : 1) || a.stock - b.stock);
      const put = db.prepare(`INSERT INTO stock_alerts (product_id, level, notified_at) VALUES (?, ?, ?)
        ON CONFLICT(product_id) DO UPDATE SET level = excluded.level, notified_at = excluded.notified_at`);
      for (const p of fresh) { // one message per product, like the other product messages
        if (Date.now() < retryAt) break;
        const r = await send(card('🚨', 'LOW STOCK ALERT', [['Product', nameOf(p)], ['Available', String(Math.max(0, p.stock))]], p.stock > 0 ? p.id : null), 'stock', p.stock > 0 ? buyButton(p.id) : null);
        if (r.ok) put.run(p.id, p.level, Date.now());
        else { backoff(); break; }   // not marked as sent, so it is tried again later
      }
    } catch (err) {
      log(`Telegram check failed: ${clean(err.message)}`);
    } finally {
      running = false;
      if (again) { again = false; current = scanNow(); }
    }
  }
  // Resolves once no check is running (used by tests, and by a clean shutdown).
  const idle = async () => { let p; do { p = current; await p; } while (running || p !== current); };

  const testMessage = () => send(`✅ <b>${BRAND}</b>: Telegram alerts are working.`, 'test');

  // Everything low or out right now, sent on request (does not change what counts as "already alerted").
  async function report() {
    const cfg = settings.notifications();
    const rows = db.prepare('SELECT id, name, name_km, stock, active FROM products WHERE active = 1 AND stock <= ? ORDER BY stock, id').all(cfg.threshold);
    const text = rows.length
      ? `📋 <b>Low-stock report · ${BRAND}</b>\n${rows.map(lineOf).join('\n')}${link('/admin/inventory', 'Open Inventory')}`
      : `📋 <b>${BRAND}</b>: every product has more than ${cfg.threshold} in stock.`;
    return { ...(await send(text, 'report')), count: rows.length };
  }

  // ---------- the daily summary ----------
  // Today's numbers (Cambodia day), in one message. Counts and totals only: no customer details.
  const KH = 7 * 3600 * 1000;
  const dayOf = (ms) => new Date(ms + KH).toISOString().slice(0, 10);
  function summaryText(now = Date.now()) {
    const day = dayOf(now);
    const from = Date.parse(`${day}T00:00:00Z`) - KH; const to = from + 24 * 3600 * 1000;
    const one = (sql, ...a) => db.prepare(sql).get(...a);
    const PAID = "status IN ('paid', 'shipped', 'delivered')";
    const at = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Phnom_Penh', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    const ago = (ms) => { const d = Math.floor((now - ms) / 86400000); return d < 1 ? 'today' : d === 1 ? '1 day ago' : `${d} days ago`; };
    const salesOf = (f, t2) => one(`SELECT COUNT(*) AS n, COALESCE(SUM(total_cents), 0) AS cents, COALESCE(SUM(discount_cents + bundle_cents + loyalty_cents), 0) AS off,
      COALESCE(SUM(fee_cents), 0) AS fees FROM orders WHERE ${PAID} AND created_at >= ? AND created_at < ?`, f, t2);
    const placed = one('SELECT COUNT(*) AS n FROM orders WHERE created_at >= ? AND created_at < ?', from, to).n;
    const sales = salesOf(from, to);
    const before = salesOf(from - 86400000, from);
    // Net profit, the same rule as the dashboard: product sales - their cost - payment fees - discounts.
    const gross = one(`SELECT COALESCE(SUM(oi.qty * (oi.unit_price_cents - COALESCE(oi.cost_cents, 0))), 0) AS n FROM order_items oi
      JOIN orders o ON o.id = oi.order_id WHERE o.${PAID} AND o.created_at >= ? AND o.created_at < ?`, from, to).n;
    const profit = gross - sales.fees - sales.off;
    const top = db.prepare(`SELECT oi.name, SUM(oi.qty) AS units, SUM(oi.qty * oi.unit_price_cents) AS cents FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.${PAID} AND o.created_at >= ? AND o.created_at < ? GROUP BY COALESCE(oi.product_id, oi.name) ORDER BY units DESC, oi.name LIMIT 3`).all(from, to);
    const cancelled = one("SELECT COUNT(*) AS n FROM orders WHERE status = 'cancelled' AND created_at >= ? AND created_at < ?", from, to).n;
    const lastOrder = one('SELECT MAX(created_at) AS t FROM orders').t;
    const topups = one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS cents FROM topup_requests WHERE status = 'approved' AND decided_at >= ? AND decided_at < ?", from, to);
    const lastTopup = one("SELECT MAX(decided_at) AS t FROM topup_requests WHERE status = 'approved'").t;
    const signups = one('SELECT COUNT(*) AS n FROM users WHERE is_admin = 0 AND created_at >= ? AND created_at < ?', from, to).n;
    const customers = one('SELECT COUNT(*) AS n FROM users WHERE is_admin = 0').n;
    const unpaid = one("SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'").n;
    const toCheck = one("SELECT COUNT(*) AS n FROM topup_requests WHERE status = 'pending'").n;
    const toSend = require('./dashboard').waitingOrders(db, { now }).count;
    const threshold = settings.notifications().threshold;
    const lowRows = db.prepare('SELECT name, stock FROM products WHERE active = 1 AND stock <= ? ORDER BY stock, name').all(threshold);
    const out = lowRows.filter((r) => r.stock < 1); const few = lowRows.filter((r) => r.stock >= 1);
    const onSale = one('SELECT COUNT(*) AS n FROM products WHERE active = 1').n;

    const B = (v) => `<b>${html(v)}</b>`;
    const list = (rows, fmt, max = 25) => rows.slice(0, max).map(fmt).join('\n') + (rows.length > max ? `\n…and ${rows.length - max} more` : '');
    const vs = sales.cents === before.cents ? 'same as yesterday' : `yesterday ${money(before.cents)}`;
    const parts = [
      `📊 <b>DAILY SUMMARY · ${BRAND}</b>\n${new Date(from + KH).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`,
      ['🛒 <b>Sales</b>',
        `Orders placed: ${B(placed)}`,
        `Paid orders: ${B(`${sales.n} · ${money(sales.cents)}`)} (${vs})`,
        `Net profit: ${B(money(profit))}`,
        ...(sales.off ? [`Discounts given: ${B(money(sales.off))}`] : []),
        ...(cancelled ? [`Cancelled: ${B(cancelled)}`] : []),
        ...(!placed && lastOrder ? [`Last order: ${html(at(lastOrder))} (${ago(lastOrder)})`] : []),
      ].join('\n'),
      ...(top.length ? [`🏆 <b>Top sellers</b>\n${top.map((r, i) => `${i + 1}. ${html(r.name)} × ${r.units} · ${money(r.cents)}`).join('\n')}`] : []),
      ['💰 <b>Top-ups</b>',
        `Top-ups approved: ${B(`${topups.n} · ${money(topups.cents)}`)}`,
        ...(!topups.n && lastTopup ? [`Last top-up: ${html(at(lastTopup))} (${ago(lastTopup)})`] : []),
      ].join('\n'),
      `👥 <b>Customers</b>\nNew customers: ${B(signups)}\nTotal customers: ${B(customers)}`,
      ['⏳ <b>Waiting for you</b>',
        `Unpaid orders: ${B(unpaid)}`,
        `Paid, to send or ship: ${B(toSend)}`,
        `Top-ups to check: ${B(toCheck)}`,
      ].join('\n'),
      [`📦 <b>Stock</b> (${onSale} products on sale)`,
        `Low or out of stock: ${B(lowRows.length)}${lowRows.length ? ` (${out.length} out · ${few.length} low)` : ''}`,
        ...(out.length ? [`\n❌ <b>Out of stock (${out.length})</b>\n${list(out, (r) => `• ${html(r.name)}`)}`] : []),
        ...(few.length ? [`\n⚠️ <b>Running low (${few.length}, alert at ${threshold} or less)</b>\n${list(few, (r) => `• ${html(r.name)}: ${r.stock} left`)}`] : []),
        ...(!lowRows.length ? ['✅ Everything is well stocked.'] : []),
      ].join('\n'),
    ];
    return { day, text: `${parts.join('\n\n')}${link('/admin', 'Open the dashboard')}` };
  }
  const sendSummary = async (now = Date.now()) => send(summaryText(now).text, 'summary');
  // Once a day, at the chosen hour (Cambodia time) or the first minute after it. Remembered, so a restart never sends it twice.
  async function dailyTick(now = Date.now()) {
    const cfg = settings.notifications();
    if (!configured || !cfg.daily) return false;
    const hour = new Date(now + KH).getUTCHours();
    if (hour < cfg.dailyHour || cfg.dailyLast === dayOf(now) || Date.now() < retryAt) return false;
    const r = await sendSummary(now);
    if (r.ok) settings.markDailySent(dayOf(now)); else backoff();
    return r.ok;
  }

  // The scan also runs once a minute, so stock that ran low by itself (an item expiring) is noticed too.
  const start = () => { if (configured && !timer) { timer = setInterval(() => { scan(); dailyTick().catch((e) => log(`Daily summary failed: ${clean(e.message)}`)); }, 60 * 1000); timer.unref(); } };
  const stop = () => { if (timer) clearInterval(timer); timer = null; };

  return { configured, chatId, api, topupButtons, queue, scan, idle, send, testMessage, report, summaryText, sendSummary, dailyTick, start, stop, last: () => last, DEFAULT_THRESHOLD };
}

module.exports = { createNotifier, DEFAULT_THRESHOLD, isPublicUrl };
