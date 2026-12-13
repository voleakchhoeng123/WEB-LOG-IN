// Usage: npm run make-admin -- someone@example.com   (add --remove to take admin rights away)
require('dotenv').config({ quiet: true });
const path = require('node:path');
const { openDb } = require('../src/db');

const [email, flag] = process.argv.slice(2);
if (!email) {
  console.error('Usage: npm run make-admin -- <email> [--remove]');
  process.exit(1);
}
const db = openDb(process.env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db'));
const r = db.prepare('UPDATE users SET is_admin = ? WHERE email = ?').run(flag === '--remove' ? 0 : 1, email.trim().toLowerCase());
if (!r.changes) {
  console.error(`No account with the email ${email}. Register it on the website first.`);
  process.exit(1);
}
console.log(`${email} is ${flag === '--remove' ? 'no longer' : 'now'} an admin.` +
  (flag === '--remove' ? '' : ' They become an Owner (full access) and log in on the normal Log in page. Use More > Staff & Permissions to add staff with limited access.'));
