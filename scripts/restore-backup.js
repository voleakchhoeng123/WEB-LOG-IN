// Unlocks a backup that was sent to Telegram: npm run restore-backup -- <file.locked> [out.db]
// Uses BACKUP_PASSPHRASE from .env (or asks for it). It only writes a new file; it never touches the live database.
// To use it: stop the shop, keep the old data/app.db somewhere safe, put the unlocked file in its place, start the shop.
require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const readline = require('node:readline');
const { unlock } = require('../src/backup');

const [input, outArg] = process.argv.slice(2);
if (!input || !fs.existsSync(input)) {
  console.error('Usage: npm run restore-backup -- <backup file.locked> [out.db]');
  process.exit(1);
}
const out = outArg || input.replace(/\.locked$/, '') + (input.endsWith('.locked') ? '' : '.db');
if (fs.existsSync(out)) { console.error(`${out} already exists. Choose another name.`); process.exit(1); }

const ask = () => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('Backup passphrase: ', (a) => { rl.close(); resolve(a); });
});
(async () => {
  const pass = process.env.BACKUP_PASSPHRASE || await ask();
  try {
    const data = unlock(fs.readFileSync(input), pass);
    fs.writeFileSync(out, data, { mode: 0o600 });
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(out, { readOnly: true });
    const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const orders = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
    db.close();
    console.log(`Unlocked: ${out} (${users} users, ${orders} orders)`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();
