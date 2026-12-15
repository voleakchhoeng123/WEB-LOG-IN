// Customer extras: Buy again, saved player IDs, reviews, "Tell me when it's back" and Telegram order updates.
const crypto = require('node:crypto');
const { t, productNames } = require('./i18n');
const { SALES } = require('./dashboard');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const LINK_MINUTES = 30;
const REVIEW_MAX = 500;

function createExtras({ db, notices, notifier, log = console.error }) {
  // ---------- saved player IDs: the last few different IDs this customer typed ----------
  const savedIds = (userId, limit = 5) => db.prepare(`SELECT account_info AS id FROM orders WHERE user_id = ? AND account_info <> ''
    GROUP BY account_info ORDER BY MAX(id) DESC LIMIT ?`).all(userId, limit).map((r) => r.id);

  // ---------- reviews ----------
  const bought = (userId, productId) => !!db.prepare(`SELECT 1 FROM orders o JOIN order_items i ON i.order_id = o.id
    WHERE o.user_id = ? AND i.product_id = ? AND o.status IN ${SALES} LIMIT 1`).get(userId, productId);
  const summary = (productId) => {
    const r = db.prepare('SELECT COUNT(*) AS n, AVG(rating) AS avg FROM reviews WHERE product_id = ? AND hidden_at IS NULL').get(productId);
    return { count: r.n, avg: r.n ? Math.round(r.avg * 10) / 10 : 0 };
  };
  // Star summaries for a list of products (shop grid): { id: { count, avg } }.
  const summaries = (ids) => {
    const out = {};
    if (!ids.length) return out;
    const rows = db.prepare(`SELECT product_id, COUNT(*) AS n, AVG(rating) AS avg FROM reviews WHERE hidden_at IS NULL
      AND product_id IN (${ids.map(() => '?').join(',')}) GROUP BY product_id`).all(...ids);
    for (const r of rows) out[r.product_id] = { count: r.n, avg: Math.round(r.avg * 10) / 10 };
    return out;
  };
  const reviewsOf = (productId, limit = 20) => db.prepare(`SELECT r.*, u.name FROM reviews r JOIN users u ON u.id = r.user_id
    WHERE r.product_id = ? AND r.hidden_at IS NULL ORDER BY r.updated_at DESC, r.id DESC LIMIT ?`).all(productId, limit);
  const myReview = (userId, productId) => db.prepare('SELECT * FROM reviews WHERE user_id = ? AND product_id = ?').get(userId, productId);
  // Returns an error message key, or null when saved. Editing keeps it hidden if the shop hid it.
  function saveReview(userId, productId, rating, body) {
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return 'Please choose from 1 to 5 stars.';
    if (body.length > REVIEW_MAX) return 'Your review is too long (500 characters at most).';
    if (!bought(userId, productId)) return 'Only customers who bought this product can review it.';
    const now = Date.now();
    db.prepare(`INSERT INTO reviews (product_id, user_id, rating, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (product_id, user_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, updated_at = excluded.updated_at`)
      .run(productId, userId, rating, body, now, now);
    return null;
  }
  const deleteReview = (userId, productId) => db.prepare('DELETE FROM reviews WHERE user_id = ? AND product_id = ?').run(userId, productId).changes > 0;
  const adminReviews = (limit, offset) => db.prepare(`SELECT r.*, u.name, u.email, p.name AS product_name, p.name_km AS product_name_km FROM reviews r
    JOIN users u ON u.id = r.user_id JOIN products p ON p.id = r.product_id ORDER BY r.updated_at DESC, r.id DESC LIMIT ? OFFSET ?`).all(limit, offset);
  const reviewCount = () => db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n;
  const setHidden = (id, hidden) => db.prepare('UPDATE reviews SET hidden_at = ? WHERE id = ?').run(hidden ? Date.now() : null, id).changes > 0;
  const reviewOne = (id) => db.prepare('SELECT r.*, u.email, p.name AS product_name FROM reviews r JOIN users u ON u.id = r.user_id JOIN products p ON p.id = r.product_id WHERE r.id = ?').get(id);

  // ---------- "Tell me when it's back" ----------
  const watching = (userId, productId) => !!db.prepare('SELECT 1 FROM stock_watch WHERE user_id = ? AND product_id = ?').get(userId, productId);
  const watch = (userId, productId) => db.prepare('INSERT OR IGNORE INTO stock_watch (user_id, product_id, created_at) VALUES (?, ?, ?)').run(userId, productId, Date.now());
  const unwatch = (userId, productId) => db.prepare('DELETE FROM stock_watch WHERE user_id = ? AND product_id = ?').run(userId, productId);
  // Tells everyone waiting for a product that is on sale again, once. Cheap when nobody waits; safe to call often.
  function scanStock() {
    try {
      const rows = db.prepare(`SELECT w.user_id, p.id, p.name, p.name_km FROM stock_watch w JOIN products p ON p.id = w.product_id
        WHERE p.active = 1 AND p.stock > 0 LIMIT 200`).all();
      for (const r of rows) {
        db.prepare('DELETE FROM stock_watch WHERE user_id = ? AND product_id = ?').run(r.user_id, r.id);
        notices.add(r.user_id, 'stock.back', r.id, { name: productNames(r).main });
      }
      return rows.length;
    } catch (err) {
      log(`Back-in-stock check failed: ${err.message}`);
      return 0;
    }
  }

  // ---------- the customer's own Telegram ----------
  let botName = null;
  async function bot() {
    if (botName) return botName;
    const r = await notifier.api('getMe');
    if (r.ok && r.result?.username) botName = r.result.username;
    return botName;
  }
  // A one-time token for https://t.me/<bot>?start=<token> (Telegram allows 1–64 of A–Z a–z 0–9 _ -).
  function linkToken(userId) {
    const token = crypto.randomBytes(24).toString('base64url');
    db.prepare('DELETE FROM tg_links WHERE user_id = ? OR expires_at < ?').run(userId, Date.now());
    db.prepare('INSERT INTO tg_links (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha(token), userId, Date.now() + LINK_MINUTES * 60000);
    return token;
  }
  // "/start <token>" from a private chat with the bot. Returns the linked user's name, or null.
  function claim(token, chat, from = {}) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || '')) || chat?.type !== 'private') return null;
    const row = db.prepare('SELECT * FROM tg_links WHERE token_hash = ?').get(sha(token));
    if (!row || row.expires_at < Date.now()) return null;
    db.prepare('DELETE FROM tg_links WHERE token_hash = ?').run(row.token_hash);
    const name = ([from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? `@${from.username}` : 'Telegram')).slice(0, 64);
    db.prepare('UPDATE users SET tg_chat_id = NULL, tg_name = NULL WHERE tg_chat_id = ? AND id <> ?').run(String(chat.id), row.user_id); // one chat, one account
    db.prepare('UPDATE users SET tg_chat_id = ?, tg_name = ? WHERE id = ?').run(String(chat.id), name, row.user_id);
    return db.prepare('SELECT id, name, lang FROM users WHERE id = ?').get(row.user_id);
  }
  const unlinkChat = (chatId) => db.prepare('UPDATE users SET tg_chat_id = NULL, tg_name = NULL WHERE tg_chat_id = ?').run(String(chatId)).changes > 0;
  const unlinkUser = (userId) => db.prepare('UPDATE users SET tg_chat_id = NULL, tg_name = NULL WHERE id = ?').run(userId);
  const send = (chatId, text) => notifier.api('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true });

  // A message to the bot (not a button tap). Handles /start <token> and /stop; anything else gets a short help line.
  async function onMessage(m) {
    if (!m?.chat || m.chat.type !== 'private' || typeof m.text !== 'string') return;
    if (String(m.chat.id) === String(notifier.chatId)) { // the shop's own chat: only the link command is meaningful here
      if (!/^\/start\s+\S/.test(m.text)) return;
    }
    const start = /^\/start(?:\s+(\S+))?/.exec(m.text);
    if (start && start[1]) {
      const u = claim(start[1], m.chat, m.from);
      return send(m.chat.id, u
        ? `✅ Linked to your SELLING KH account (${u.name}). You will get your order and top-up updates here. Send /stop to turn them off.\n\n✅ បានភ្ជាប់ជាមួយគណនី SELLING KH របស់អ្នក។ អ្នកនឹងទទួលបានព័ត៌មានការបញ្ជាទិញ និងការបញ្ចូលប្រាក់នៅទីនេះ។ ផ្ញើ /stop ដើម្បីបិទ។`
        : '⚠️ This link has expired. Please press "Link Telegram" on your account page again.\n\n⚠️ តំណនេះផុតកំណត់ហើយ។ សូមចុច "ភ្ជាប់ Telegram" នៅទំព័រគណនីរបស់អ្នកម្តងទៀត។');
    }
    if (/^\/stop\b/.test(m.text)) {
      const had = unlinkChat(m.chat.id);
      return send(m.chat.id, had ? '🔕 Updates turned off. You can link again from your account page.\n\n🔕 បានបិទការជូនដំណឹង។' : 'This chat is not linked to an account.');
    }
    return send(m.chat.id, 'To get your order updates here, open your account page on the SELLING KH website and press "Link Telegram".\n\nដើម្បីទទួលព័ត៌មានការបញ្ជាទិញនៅទីនេះ សូមបើកទំព័រគណនីលើគេហទំព័រ SELLING KH ហើយចុច "ភ្ជាប់ Telegram"។');
  }

  return {
    savedIds, bought, summary, summaries, reviewsOf, myReview, saveReview, deleteReview, adminReviews, reviewCount, setHidden, reviewOne,
    watching, watch, unwatch, scanStock, bot, linkToken, claim, unlinkUser, onMessage, send, REVIEW_MAX,
  };
}

module.exports = { createExtras };
