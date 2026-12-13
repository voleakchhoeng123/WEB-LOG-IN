// Safe copy of the live database: npm run backup
// Works while the site is running (SQLite "VACUUM INTO" takes a consistent snapshot).
// Copies go to ./backups (or BACKUP_DIR); the newest BACKUP_KEEP (default 14) are kept.
// With BACKUP_PASSPHRASE (12+ characters) and Telegram set in .env, a locked copy is also sent to Telegram.
// The shop does this by itself every night too (BACKUP_HOUR, Cambodia time); this command is for "right now".
// The files contain customer data and password hashes, so they are readable by the owner only.
require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/db');
const { createBackups } = require('../src/backup');

const env = process.env;
const dbFile = env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db');
if (!fs.existsSync(dbFile)) {
  console.error(`No database found at ${dbFile}. Nothing to back up.`);
  process.exit(1);
}
const db = openDb(dbFile);
const backups = createBackups({ db, dir: path.resolve(env.BACKUP_DIR || path.join(__dirname, '..', 'backups')), keep: Math.max(1, Number(env.BACKUP_KEEP) || 14),
  passphrase: env.BACKUP_PASSPHRASE || '', telegram: { token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID } });
backups.runNow('by hand').then((r) => {
  db.close();
  if (!r.ok) { console.error(`Backup failed: ${r.error}`); process.exit(1); }
  console.log(`Backup saved: ${r.file} (${r.users} users, ${r.orders} orders)${r.removed ? `; removed ${r.removed} old backup(s)` : ''}`);
  if (r.sent?.ok) console.log('A locked copy was sent to Telegram.');
  else if (r.sent) console.log(`Not sent to Telegram: ${r.sent.error}`);
  else console.log('Only on this computer (set BACKUP_PASSPHRASE and Telegram in .env to also keep a locked copy in Telegram).');
});
