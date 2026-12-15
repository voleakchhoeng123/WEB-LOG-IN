// Approve / Reject buttons under Telegram top-up messages.
//
// The shop asks Telegram for button taps (getUpdates, a long wait of up to 25 s, then again). No webhook and no public
// address are needed, so it works on a computer as well as on the server.
//
// Safety:
// - only taps inside the shop's own chat (TELEGRAM_CHAT_ID) count; a forwarded message's buttons do nothing elsewhere;
// - every tap asks "are you sure?" first, so a slip of the finger changes nothing;
// - the decision goes through the same code as the Payments page: a request is approved or rejected once, never twice;
// - it is written in the Activity log as done by the shop owner, "from Telegram", with the Telegram name of who tapped.

const { usd } = require('./money');

function createTgActions({ db, notifier, wallet, notices, activity, tx, onMessage = null, log = () => {} }) {
  let offset = 0;
  let running = false;
  let stopped = false;
  let quietUntil = 0; // after a "someone else is reading this bot" answer, try again later without filling the log

  const owner = () => db.prepare('SELECT id FROM users WHERE is_admin = 1 AND staff_role IS NULL AND suspended_at IS NULL ORDER BY id LIMIT 1').get();
  const requestOf = (id) => db.prepare('SELECT r.*, u.email FROM topup_requests r JOIN users u ON u.id = r.user_id WHERE r.id = ?').get(id);
  const whoTapped = (from = {}) => ([from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? `@${from.username}` : `Telegram user ${from.id}`)).slice(0, 64);
  const STATUS = { approved: '✅ Approved', rejected: '❌ Rejected', cancelled: '↩️ Cancelled by the customer' };

  const answer = (cq, text) => notifier.api('answerCallbackQuery', { callback_query_id: cq.id, text: String(text).slice(0, 190) });
  const setButtons = (cq, rows) => notifier.api('editMessageReplyMarkup', {
    chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: rows } });
  // One button that only says what happened (tapping it just shows the same words again).
  const doneButton = (cq, id, label) => setButtons(cq, [[{ text: label, callback_data: `tu:done:${id}` }]]);

  async function handle(cq) {
    const m = /^tu:(ask|rej|ok|no|back|done):(\d{1,12})$/.exec(String(cq.data || ''));
    if (!m || !cq.message) return answer(cq, 'This button is no longer used.');
    if (String(cq.message.chat?.id) !== String(notifier.chatId)) return answer(cq, 'These buttons only work in the shop chat.');
    const [, act, idText] = m; const id = Number(idText);
    const r = requestOf(id);
    if (!r) return answer(cq, `Top-up #${id} was not found.`);
    const bonus = wallet.bonusFor(r.amount_cents, r.bonus_bp);
    const total = usd(r.amount_cents + bonus);
    if (r.status !== 'pending') {
      const label = `${STATUS[r.status] || r.status} · #${id}`;
      await doneButton(cq, id, label);
      return answer(cq, act === 'done' ? label : `Already decided: ${label}.`);
    }
    if (act === 'ask') {
      await setButtons(cq, [[{ text: `✅ Yes, add ${total} to ${r.email}`.slice(0, 60), callback_data: `tu:ok:${id}` }], [{ text: '↩️ Back', callback_data: `tu:back:${id}` }]]);
      return answer(cq, `Approve top-up #${id}? Tap "Yes" to confirm.`);
    }
    if (act === 'rej') {
      await setButtons(cq, [[{ text: `❌ Yes, reject #${id}`, callback_data: `tu:no:${id}` }], [{ text: '↩️ Back', callback_data: `tu:back:${id}` }]]);
      return answer(cq, `Reject top-up #${id}? Tap "Yes" to confirm.`);
    }
    if (act === 'back' || act === 'done') {
      await setButtons(cq, notifier.topupButtons(id).inline_keyboard);
      return answer(cq, 'OK, nothing changed.');
    }
    const admin = owner();
    if (!admin) return answer(cq, 'No shop owner account found. Please use the Payments page.');
    const who = whoTapped(cq.from);
    let result;
    if (act === 'ok') {
      try { tx(() => { result = wallet.approve(id, admin.id); }); } catch (err) {
        if (err.code !== 'LIMIT') throw err;
        result = { error: 'limit' };
      }
      if (result.error === 'limit') return answer(cq, 'Not approved: it would take the balance over the limit. Please check on the Payments page.');
    } else {
      tx(() => { result = wallet.reject(id, admin.id, ''); });
    }
    if (!result.ok) { // decided on the Payments page a moment ago
      const now = requestOf(id);
      await doneButton(cq, id, `${STATUS[now.status] || now.status} · #${id}`);
      return answer(cq, 'Already decided on the Payments page.');
    }
    const req = result.request;
    if (act === 'ok') {
      notices.add(req.user_id, 'topup.approved', req.id, { cents: req.amount_cents + bonus });
      notifier.queue('topupdone', req.id, { via: 'telegram', by: who }); notifier.scan(); // "✅ Top-up successful"
      activity.log(admin.id, 'topup.approved_tg', { email: r.email, amount: usd(r.amount_cents) + (result.bonus ? ` (+${usd(result.bonus)} bonus)` : ''), who });
      await doneButton(cq, id, `✅ Approved by ${who} · balance ${usd(result.balance)}`.slice(0, 60));
      return answer(cq, `Approved. ${r.email} now has ${usd(result.balance)}.`);
    }
    notices.add(req.user_id, 'topup.rejected', req.id, { cents: req.amount_cents, note: '' });
    activity.log(admin.id, 'topup.rejected_tg', { email: r.email, amount: usd(r.amount_cents), who });
    await doneButton(cq, id, `❌ Rejected by ${who}`.slice(0, 60));
    return answer(cq, `Rejected top-up #${id}.`);
  }

  // One round: wait for taps (up to 25 s), handle them, and tell Telegram they are done (the next offset).
  async function poll() {
    if (Date.now() < quietUntil) return;
    const r = await notifier.api('getUpdates', { offset, timeout: 25, allowed_updates: ['callback_query', 'message'] }, 35000);
    if (!r.ok) {
      if (r.status === 409) { log('Telegram buttons: another copy of the shop (or a webhook) is reading this bot. Trying again in 5 minutes.'); quietUntil = Date.now() + 5 * 60 * 1000; }
      else quietUntil = Date.now() + 15000;
      return;
    }
    for (const u of r.result || []) {
      offset = Math.max(offset, u.update_id + 1);
      if (u.message && onMessage) {
        try { await onMessage(u.message); } catch (err) { log(`Telegram message failed: ${err.message}`); }
        continue;
      }
      if (!u.callback_query) continue;
      try { await handle(u.callback_query); } catch (err) { log(`Telegram button failed: ${err.message}`); }
    }
  }

  async function loop() {
    while (!stopped) {
      await poll();
      if (Date.now() < quietUntil) await new Promise((res) => setTimeout(res, Math.min(quietUntil - Date.now(), 60000)).unref());
    }
    running = false;
  }
  const start = () => { if (notifier.configured && !running) { running = true; stopped = false; loop(); } };
  const stop = () => { stopped = true; };

  return { start, stop, handle, poll };
}

module.exports = { createTgActions };
