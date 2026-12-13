// Safe copy of the live database: npm run backup
// Works while the site is running (SQLite "VACUUM INTO" takes a consistent snapshot).
// Copies go to ./backups (or BACKUP_DIR); the newest BACKUP_KEEP (default 14) are kept.
// The files contain customer data and password hashes, so they are readable by the owner only.
require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/db');

const dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db');
const dir = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups'));
const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 14);

if (!fs.existsSync(dbFile)) {
  console.error(`No database found at ${dbFile}. Nothing to back up.`);
  process.exit(1);
}
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

const stamp = new Date().toISOString().replace(/[:T.]/g, '-').slice(0, 23); // 2026-12-12-14-30-05-123 (milliseconds: never collides)
const target = path.join(dir, `app-${stamp}.db`);
const db = openDb(dbFile);
db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
db.close();
fs.chmodSync(target, 0o600);

// Check the copy opens and has our tables before trusting it.
const copy = openDb(target);
const users = copy.prepare('SELECT COUNT(*) AS n FROM users').get().n;
const orders = copy.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
copy.close();

// Delete the oldest copies beyond the limit.
const old = fs.readdirSync(dir).filter((f) => /^app-.*\.db$/.test(f)).sort().slice(0, -keep);
for (const f of old) fs.unlinkSync(path.join(dir, f));

console.log(`Backup saved: ${target} (${users} users, ${orders} orders)${old.length ? `; removed ${old.length} old backup(s)` : ''}`);
