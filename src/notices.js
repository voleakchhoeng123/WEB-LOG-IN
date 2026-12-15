// Telling the customer: a short update in their account (with a number on the Account button), and an email when
// Gmail is set up. Only the kind and a few values are stored, so the sentence is built in the reader's language.
// Messages never contain codes, links to products or other delivery details: the customer opens the order for those.
const { t, runWith } = require('./i18n');
const { usd } = require('./money');
const { orderNo } = require('./numbering');

const NOTICE_TEXT = {
  'order.paid': 'Order {no}: your payment was received.',
  'order.ready': 'Order {no}: your code or link is ready.',
  'order.shipped': 'Order {no} is on its way.',
  'order.delivered': 'Order {no} was delivered.',
  'order.cancelled': 'Order {no} was cancelled by the shop.',
  'order.refunded': 'Order {no} was cancelled by the shop. {amount} is back in your balance.',
  'order.expired': 'Order {no} was cancelled because it was not paid in time.',
  'topup.approved': 'Your top-up was approved: {amount} was added to your balance.',
  'topup.rejected': 'Your top-up request of {amount} was not approved.',
  'stock.back': '{name} is back in stock.',
  'referral.reward': 'Your friend made their first order: {amount} was added to your balance.',
  'referral.welcome': 'Welcome gift: {amount} was added to your balance because a friend invited you.',
};

const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function createNotices({ db, mailer, baseUrl = '', log = console.error }) {
  // The sentence in the current language. Not HTML-escaped.
  const sentence = (n) => {
    const d = n.detail || {};
    const text = t(NOTICE_TEXT[n.kind] || n.kind, { no: orderNo(n.ref_id), amount: usd(d.cents || 0), name: d.name || '' });
    return d.note ? `${text} ${t('Reason: {note}', { note: d.note })}` : text;
  };
  const linkOf = (n) => (n.kind.startsWith('topup.') || n.kind.startsWith('referral.') ? '/wallet' : n.kind.startsWith('stock.') ? `/shop/${n.ref_id}` : `/orders/${n.ref_id}`);

  // Sends the email for one update. Never throws; the update in the account is there whatever happens.
  async function email(userId, n) {
    if (!mailer || mailer.mode === 'console') return; // Gmail is not set up: nothing is sent
    try {
      const u = db.prepare('SELECT email, name, lang FROM users WHERE id = ?').get(userId);
      if (!u) return;
      const url = `${baseUrl}${linkOf(n)}`;
      const message = runWith(u.lang === 'km' ? 'km' : 'en', () => {
        const hi = t('Hi {name},', { name: u.name });
        const body = sentence(n);
        const open = t('Open it here');
        return { to: u.email, subject: body.slice(0, 150), text: `${hi}\n\n${body}\n\n${open}: ${url}`,
          html: `<p>${escHtml(hi)}</p><p>${escHtml(body)}</p><p><a href="${escHtml(url)}">${escHtml(open)}</a></p>` };
      });
      await mailer.send(message);
    } catch (err) {
      log(`Could not send an update email: ${err.message}`);
    }
  }

  // The customer's own Telegram (linked from the account page): the same sentence and a link. Never throws.
  let telegram = null; // (chatId, text) => Promise, set by the shop once the bot is known
  const setTelegram = (fn) => { telegram = fn; };
  async function tg(userId, n) {
    if (!telegram) return;
    try {
      const u = db.prepare('SELECT tg_chat_id, lang FROM users WHERE id = ?').get(userId);
      if (!u || !u.tg_chat_id) return;
      const msg = runWith(u.lang === 'km' ? 'km' : 'en', () => `${sentence(n)}\n\n${t('Open it here')}: ${baseUrl}${linkOf(n)}`);
      const r = await telegram(u.tg_chat_id, msg);
      // They blocked the bot or deleted the chat: stop trying.
      if (r && !r.ok && r.status === 403) db.prepare('UPDATE users SET tg_chat_id = NULL, tg_name = NULL WHERE id = ?').run(userId);
    } catch (err) {
      log(`Could not send a Telegram update: ${err.message}`);
    }
  }

  // Call after the change is saved. An update still unread is refreshed, not repeated (and not emailed twice).
  function add(userId, kind, refId, detail = {}) {
    if (!Object.hasOwn(NOTICE_TEXT, kind)) return;
    try {
      const same = db.prepare('SELECT id FROM notices WHERE user_id = ? AND kind = ? AND ref_id = ? AND read_at IS NULL').get(userId, kind, refId);
      if (same) { db.prepare('UPDATE notices SET detail = ?, created_at = ? WHERE id = ?').run(JSON.stringify(detail), Date.now(), same.id); return; }
      db.prepare('INSERT INTO notices (user_id, kind, ref_id, detail, created_at) VALUES (?, ?, ?, ?, ?)').run(userId, kind, refId, JSON.stringify(detail), Date.now());
      email(userId, { kind, ref_id: refId, detail });
      tg(userId, { kind, ref_id: refId, detail });
    } catch (err) {
      log(`Could not record an update for a customer: ${err.message}`); // never stops the change that caused it
    }
  }

  const list = (userId, limit = 8) => db.prepare('SELECT * FROM notices WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(userId, limit)
    .map((n) => { let detail = {}; try { detail = JSON.parse(n.detail); } catch { /* keep empty */ } return { ...n, detail }; });
  const unread = (userId) => db.prepare('SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND read_at IS NULL').get(userId).n;
  const unreadOrders = (userId) => new Set(db.prepare("SELECT ref_id FROM notices WHERE user_id = ? AND read_at IS NULL AND kind LIKE 'order.%'").all(userId).map((r) => r.ref_id));
  const markAllRead = (userId) => db.prepare('UPDATE notices SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(Date.now(), userId);
  const markOrderRead = (userId, orderId) => db.prepare("UPDATE notices SET read_at = ? WHERE user_id = ? AND ref_id = ? AND kind LIKE 'order.%' AND read_at IS NULL").run(Date.now(), userId, orderId);
  const markTopupsRead = (userId) => db.prepare("UPDATE notices SET read_at = ? WHERE user_id = ? AND kind LIKE 'topup.%' AND read_at IS NULL").run(Date.now(), userId);

  return { add, setTelegram, list, unread, unreadOrders, markAllRead, markOrderRead, markTopupsRead, sentence, linkOf };
}

module.exports = { createNotices, NOTICE_TEXT };
