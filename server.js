require('dotenv').config({ quiet: true });
const { createApp } = require('./src/app');

const { parseUsd } = require('./src/money');

const env = process.env;
const cents = (v, fallback) => parseUsd(v) ?? fallback; // "1.5" -> 150
const { ensureDefaultAdmin } = require('./src/admin');

const { app, mailer, db, notifier, expireUnpaid, checkKhqr } = createApp({
  baseUrl: env.BASE_URL,
  sessionSecret: env.SESSION_SECRET,
  dbFile: env.DB_FILE,
  requireGmail: env.REQUIRE_GMAIL === 'true',
  gmailUser: env.GMAIL_USER,
  gmailAppPassword: env.GMAIL_APP_PASSWORD,
  googleClientId: env.GOOGLE_CLIENT_ID,
  googleClientSecret: env.GOOGLE_CLIENT_SECRET,
  khrRate: env.KHR_RATE,
  deliveryPhnomPenh: cents(env.DELIVERY_PHNOM_PENH, 150),
  deliveryProvince: cents(env.DELIVERY_PROVINCE, 300),
  payments: { aba: env.PAY_ABA, wing: env.PAY_WING, acleda: env.PAY_ACLEDA },
  telegram: { token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID },
  bakongToken: env.BAKONG_TOKEN,
});

ensureDefaultAdmin(db, {
  email: env.ADMIN_EMAIL,
  password: env.ADMIN_PASSWORD,
  live: (env.BASE_URL || '').startsWith('https://'),
  log: (m) => console.log(m),
});

const port = Number(env.PORT) || 3000;
app.listen(port, () => {
  console.log(`SELLING KH running at ${env.BASE_URL || `http://localhost:${port}`}`);
  console.log(mailer.mode === 'gmail'
    ? `Emails are sent from ${env.GMAIL_USER}`
    : 'GMAIL_USER not set: reset emails are printed here in the console instead of sent.');
  notifier.start(); // stock alerts to Telegram, if the bot is set up in .env
  console.log(notifier.configured ? 'Telegram alerts are on.' : 'Telegram alerts are off (no TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID).');
  // Cancel unpaid orders on time even when nobody is browsing the shop.
  const expire = () => { try { expireUnpaid(); } catch (err) { console.error('Could not cancel unpaid orders:', err.message); } };
  expire();
  setInterval(expire, 60 * 1000).unref();
  // KHQR orders: ask Bakong every 20 seconds whether a waiting QR was paid (only when BAKONG_TOKEN is set).
  setInterval(() => { checkKhqr().catch((err) => console.error('KHQR check failed:', err.message)); }, 20 * 1000).unref();
  console.log(env.BAKONG_TOKEN ? 'KHQR payments are confirmed automatically.' : 'KHQR payments are checked by hand (no BAKONG_TOKEN).');
  console.log(env.GOOGLE_CLIENT_ID ? '"Continue with Google" is on.' : '"Continue with Google" is off (no GOOGLE_CLIENT_ID).');
});
