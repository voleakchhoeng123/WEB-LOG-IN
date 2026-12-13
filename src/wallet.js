// The account balance ("wallet"). Money is stored as USD cents. The balance can never go below 0 (the database
// refuses it too), and every movement is written to wallet_log. Call move() inside a transaction, together with
// whatever else must succeed or fail with it (an order, an approval ...).

const crypto = require('node:crypto');
const { topupPrefix } = require('./numbering');

const MIN_TOPUP = 100;          // $1.00
const MAX_TOPUP = 100000;       // $1,000.00 in one request
const MAX_BALANCE = 1000000;    // $10,000.00 in an account
const MAX_WAITING = 3;          // top-up requests one customer may have waiting at the same time

function createWallet(db) {
  const bump = db.prepare(`UPDATE users SET balance_cents = balance_cents + ? WHERE id = ?
    AND balance_cents + ? >= 0 AND balance_cents + ? <= ?`);
  const read = db.prepare('SELECT balance_cents FROM users WHERE id = ?');
  const note = db.prepare('INSERT INTO wallet_log (user_id, kind, amount_cents, balance_after, ref, admin_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');

  const balance = (userId) => read.get(userId)?.balance_cents ?? 0;

  // Adds (or, if negative, takes) cents. Returns the new balance, or null when that would go below 0 or over the limit.
  function move(userId, cents, kind, { ref = '', adminId = null } = {}) {
    if (!Number.isSafeInteger(cents) || cents === 0) return null;
    if (bump.run(cents, userId, cents, cents, MAX_BALANCE).changes !== 1) return null;
    const after = balance(userId);
    note.run(userId, kind, cents, after, String(ref).slice(0, 200), adminId, Date.now());
    return after;
  }

  const history = (userId, limit = 30) => db.prepare('SELECT * FROM wallet_log WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit);

  // ---- top-up requests ----
  const requestsOf = (userId, limit = 20) => db.prepare('SELECT * FROM topup_requests WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit);
  const waitingCount = (userId) => db.prepare("SELECT COUNT(*) AS n FROM topup_requests WHERE user_id = ? AND status = 'pending'").get(userId).n;
  // The bonus percentage (in basis points: 500 = 5%) is kept with the request, so a customer always gets what they were shown.
  const bonusFor = (cents, bp) => Math.round((cents * (bp || 0)) / 10000);
  const addRequest = (userId, cents, method, reference, bonusBp = 0) => Number(db.prepare(
    'INSERT INTO topup_requests (user_id, amount_cents, method, reference, bonus_bp, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(userId, cents, method, reference, bonusBp, Date.now()).lastInsertRowid);
  const pending = (limit = 100) => db.prepare(`SELECT r.*, u.name, u.email FROM topup_requests r JOIN users u ON u.id = r.user_id
    WHERE r.status = 'pending' ORDER BY r.id LIMIT ?`).all(limit);
  const oneRequest = (id) => db.prepare('SELECT r.*, u.name, u.email FROM topup_requests r JOIN users u ON u.id = r.user_id WHERE r.id = ?').get(id);

  // Approve: credits the customer and closes the request, in one go. Only a request that is still waiting can be decided,
  // so pressing Approve twice (or two admins at once) can never pay out twice. Returns { ok } or { error }.
  function approve(id, adminId) {
    const r = oneRequest(id);
    if (!r) return { error: 'gone' };
    const bonus = bonusFor(r.amount_cents, r.bonus_bp);
    if (db.prepare("UPDATE topup_requests SET status = 'approved', bonus_cents = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
      .run(bonus, Date.now(), adminId, id).changes !== 1) return { error: 'decided' };
    let after = move(r.user_id, r.amount_cents, 'topup', { ref: `Top-up request #${id}`, adminId });
    if (after !== null && bonus > 0) after = move(r.user_id, bonus, 'bonus', { ref: `bonus:${r.bonus_bp}`, adminId });
    if (after === null) throw Object.assign(new Error('balance limit'), { code: 'LIMIT' }); // the caller's transaction undoes everything
    return { ok: true, request: r, balance: after, bonus };
  }
  function reject(id, adminId, reason = '') {
    const r = oneRequest(id);
    if (!r) return { error: 'gone' };
    if (db.prepare("UPDATE topup_requests SET status = 'rejected', note = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
      .run(String(reason).slice(0, 200), Date.now(), adminId, id).changes !== 1) return { error: 'decided' };
    return { ok: true, request: r };
  }

  // A short code for the customer to write in the note of their payment, like TOPUP-7K3QX2 (no look-alike letters or digits).
  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function newReference() {
    for (;;) {
      const code = `${topupPrefix()}${Array.from(crypto.randomBytes(6), (b) => ALPHABET[b % ALPHABET.length]).join('')}`;
      if (!db.prepare('SELECT 1 FROM topup_requests WHERE reference = ?').get(code)) return code;
    }
  }

  return { bonusFor, newReference, move, balance, history, requestsOf, waitingCount, addRequest, pending, oneRequest, approve, reject };
}

module.exports = { createWallet, MIN_TOPUP, MAX_TOPUP, MAX_BALANCE, MAX_WAITING };
