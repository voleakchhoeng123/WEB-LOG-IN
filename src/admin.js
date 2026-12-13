// Makes sure there is a shop admin to log in with, so you can open the dashboard on day one.
const bcrypt = require('bcryptjs');

const DEFAULT_EMAIL = 'admin@shop.local';
const DEFAULT_PASSWORD = 'admin12345';

// email / password come from ADMIN_EMAIL / ADMIN_PASSWORD in .env. Leave them empty to use the defaults.
// `live` is true when the site runs on a public https:// address.
// Returns a short status (also used by the tests).
function ensureDefaultAdmin(db, { email, password, live = false, log = () => {} } = {}) {
  const addr = String(email || DEFAULT_EMAIL).trim().toLowerCase();
  const custom = !!password;
  const pass = custom ? String(password) : DEFAULT_PASSWORD;

  // A well-known password must never protect a live shop.
  if (live && !custom) {
    log('No default admin was created: this site is on https://, so set ADMIN_EMAIL and ADMIN_PASSWORD in .env.');
    return 'skipped-live';
  }
  if (pass.length < 8 || pass.length > 72) {
    log('ADMIN_PASSWORD must be 8 to 72 characters. No admin was created.');
    return 'bad-password';
  }

  const existing = db.prepare('SELECT * FROM users WHERE email = ?').get(addr);
  if (!existing) {
    db.prepare('INSERT INTO users (email, name, password_hash, google_id, created_at, is_admin) VALUES (?, ?, ?, NULL, ?, 1)')
      .run(addr, 'Admin', bcrypt.hashSync(pass, 12), Date.now());
    log(custom
      ? `Admin account created: ${addr} (sign in at /login)`
      : `Default admin created. Log in at /login with ${addr} / ${DEFAULT_PASSWORD}  (change it before going live: set ADMIN_EMAIL and ADMIN_PASSWORD in .env)`);
    return 'created';
  }

  // An account with this email already exists. We never promote it: it may belong to someone else.
  if (!existing.is_admin) {
    log(`${addr} already exists and is not an admin, so it was left alone. Run: npm run make-admin -- ${addr}`);
    return 'exists-not-admin';
  }
  // The .env password is the source of truth: change it there and restart to change the login.
  if (custom && !(existing.password_hash && bcrypt.compareSync(pass, existing.password_hash))) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(pass, 12), existing.id);
    db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ?").run(existing.id);
    log(`Admin password for ${addr} was updated from ADMIN_PASSWORD.`);
    return 'password-updated';
  }
  return 'ok';
}

module.exports = { ensureDefaultAdmin, DEFAULT_EMAIL, DEFAULT_PASSWORD };
