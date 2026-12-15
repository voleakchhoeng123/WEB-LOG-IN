// Approve / Reject buttons under Telegram top-up messages.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const CHAT = '-100';
let fake, server, db, notifier, tg;
const calls = [];            // every Bot API call: { method, body }
let updates = [];            // what the next getUpdates answers

before(async () => {
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const method = req.url.split('/').pop();
      const parsed = JSON.parse(body || '{}');
      calls.push({ method, body: parsed });
      res.setHeader('content-type', 'application/json');
      if (method === 'getUpdates') { const out = updates; updates = []; return res.end(JSON.stringify({ ok: true, result: out })); }
      res.end(JSON.stringify({ ok: true, result: true }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  db = openDb(':memory:');
  const built = createApp({ sessionSecret: 'x'.repeat(40), db, rateLimit: false,
    telegram: { token: '1:t', chatId: CHAT, apiBase: `http://127.0.0.1:${fake.address().port}` } });
  ({ notifier, tgActions: tg } = built);
  server = await new Promise((r) => { const sv = built.app.listen(0, '127.0.0.1', () => r(sv)); });
  db.prepare("INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES ('boss@shop.com', 'Boss', ?, 1, 1)").run(bcrypt.hashSync('x', 4));
});
after(() => { notifier.stop(); tg.stop(); server.close(); fake.close(); });
beforeEach(async () => {
  await notifier.idle();
  calls.length = 0; updates = [];
  db.exec("DELETE FROM notices; DELETE FROM telegram_queue; DELETE FROM wallet_log; DELETE FROM topup_requests; DELETE FROM activity_log; DELETE FROM users WHERE is_admin = 0;");
});

const customer = (balance = 0) => Number(db.prepare("INSERT INTO users (email, name, password_hash, created_at, balance_cents) VALUES ('dara@gmail.com', 'Dara', 'x', 1, ?)").run(balance).lastInsertRowid);
const request = (userId, cents = 1000, bonusBp = 0) => Number(db.prepare("INSERT INTO topup_requests (user_id, amount_cents, method, reference, bonus_bp, created_at) VALUES (?, ?, 'acleda', 'TU-1', ?, ?)")
  .run(userId, cents, bonusBp, Date.now()).lastInsertRowid);
let nextId = 1;
const tap = (data, { chat = CHAT, from = { id: 7, first_name: 'Milo' } } = {}) =>
  tg.handle({ id: String(nextId++), data, from, message: { message_id: 55, chat: { id: Number(chat) } } });
const last = (method) => calls.filter((c) => c.method === method).pop()?.body;
const balance = (id) => db.prepare('SELECT balance_cents FROM users WHERE id = ?').get(id).balance_cents;
const status = (id) => db.prepare('SELECT status FROM topup_requests WHERE id = ?').get(id).status;

test('a top-up message comes with Approve and Reject buttons, on its own', async () => {
  const id = request(customer());
  notifier.queue('topup', id); notifier.scan(); await notifier.idle();
  const sent = last('sendMessage');
  assert.match(sent.text, new RegExp(`Top-up request #${id}`));
  assert.deepEqual(sent.reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`tu:ask:${id}`, `tu:rej:${id}`]);
});

test('Approve asks first, then credits once (with the bonus), tells the customer and writes the log', async () => {
  const u = customer(200); const id = request(u, 1000, 500);
  await tap(`tu:ask:${id}`);
  assert.equal(status(id), 'pending'); assert.equal(balance(u), 200); // nothing yet
  assert.match(last('editMessageReplyMarkup').reply_markup.inline_keyboard[0][0].text, /Yes, add \$10\.50 to dara@gmail\.com/);
  await tap(`tu:ok:${id}`);
  assert.equal(status(id), 'approved'); assert.equal(balance(u), 1250);
  assert.match(last('answerCallbackQuery').text, /Approved\. dara@gmail\.com now has \$12\.50/);
  assert.match(last('editMessageReplyMarkup').reply_markup.inline_keyboard[0][0].text, /Approved by Milo · balance \$12\.50/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND kind = 'topup.approved'").get(u).n, 1);
  await notifier.idle();
  assert.match(calls.filter((c) => c.method === 'sendMessage').map((c) => c.body.text).join('\n'), new RegExp(`Top-up #${id} successful</b>: \\$10\\.00 \\+ \\$0\\.50 bonus[\\s\\S]*Approved on Telegram by Milo[\\s\\S]*Balance now \\$12\\.50`));
  const log = db.prepare("SELECT * FROM activity_log WHERE action = 'topup.approved_tg'").get();
  assert.deepEqual(JSON.parse(log.detail), { email: 'dara@gmail.com', amount: '$10.00 (+$0.50 bonus)', who: 'Milo' });
  // an old "Yes" tapped again (or a second person) never pays twice
  await tap(`tu:ok:${id}`);
  assert.equal(balance(u), 1250);
  assert.match(last('answerCallbackQuery').text, /Already decided/);
});

test('Reject asks first, then rejects; Back puts the buttons back and changes nothing', async () => {
  const u = customer(); const id = request(u);
  await tap(`tu:rej:${id}`);
  await tap(`tu:back:${id}`);
  assert.equal(status(id), 'pending');
  assert.deepEqual(last('editMessageReplyMarkup').reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`tu:ask:${id}`, `tu:rej:${id}`]);
  await tap(`tu:rej:${id}`); await tap(`tu:no:${id}`);
  assert.equal(status(id), 'rejected'); assert.equal(balance(u), 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND kind = 'topup.rejected'").get(u).n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action = 'topup.rejected_tg'").get().n, 1);
});

test('taps from another chat, or odd button data, change nothing', async () => {
  const u = customer(); const id = request(u);
  await tap(`tu:ok:${id}`, { chat: '-999' });
  assert.equal(status(id), 'pending'); assert.match(last('answerCallbackQuery').text, /only work in the shop chat/);
  await tap(`tu:ok:${id}; DROP TABLE users`);
  assert.equal(status(id), 'pending'); assert.match(last('answerCallbackQuery').text, /no longer used/);
});

test('a request already approved on the Payments page just shows its state', async () => {
  const u = customer(); const id = request(u);
  db.prepare("UPDATE topup_requests SET status = 'approved' WHERE id = ?").run(id);
  await tap(`tu:ask:${id}`);
  assert.match(last('answerCallbackQuery').text, /Already decided: ✅ Approved/);
  assert.equal(last('editMessageReplyMarkup').reply_markup.inline_keyboard[0][0].callback_data, `tu:done:${id}`);
});

test('polling picks up a tap and moves past it', async () => {
  const u = customer(); const id = request(u);
  updates = [{ update_id: 41, callback_query: { id: 'q1', data: `tu:ask:${id}`, from: { id: 7, username: 'boss' }, message: { message_id: 9, chat: { id: Number(CHAT) } } } }];
  await tg.poll();
  assert.match(last('answerCallbackQuery').text, new RegExp(`Approve top-up #${id}\\?`));
  await tg.poll();
  assert.equal(last('getUpdates').offset, 42);
});
